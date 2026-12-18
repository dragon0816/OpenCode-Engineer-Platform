# OEP 階段與任務清單

## 目前有效任務（2026-11-24 復盤後，以此節為準）

完整分析見 [任務清單復盤](reviews/TASKS_RETROSPECTIVE_2026-11-24.md)。下方各階段段落保留為歷史紀錄；已過時或重複的項目已標註結案原因。本節的「L數字」指復盤時（main `0c6b561`）的行號。

### 常設發行關卡

- 每次合併到 main 前，技術負責人在 OEP 與所有 OpenCode 程序關閉的狀態下，依 `HANDOFF.md`「驗證流程」跑完整清單，包含 web、install、upgrade、backup、excel 與 bundled 安裝測試。各段落內「審核者補跑 web／excel／install／upgrade／backup」的子句一律以此為準。最近一次全部通過：main `0c6b561`（2026-11-24）。
- [ ] 1.0.11 發行前重跑安裝、升級及 bundled 關卡，驗證 1.0.10 Python 快取的清理與回退，以及安裝、啟動、XLSX／PDF 工作程序執行後的發行清單。 [決策紀錄](DECISIONS.md#2026-11-26-bundled-python-安裝完整性)
- [x] 依擁有者方案 A 改以助理能力控制 Excel 產出，移除對話用途選單，並以 Web migration `025_workbook_capability.sql` 保留舊會話授權。上線前由技術負責人執行 live Excel 關卡。 [決策紀錄](DECISIONS.md#2026-11-26-excel-產出改為助理能力擁有者方案-a)

### 安裝程式：版本資料夾遺失時重新安裝、以系統管理員身分執行時先警告（2026-12-16，分支 `t3/installer-missing-version`，預定 1.0.65）

- [x] current.json 所指的版本資料夾遺失或驗證失敗時，不再回報「已安裝」，改為首次安裝：同版本、舊版本與 `/REPAIR` 都適用，並重建開始功能表捷徑與（勾選時的）桌面捷徑。`Install-OEP.ps1` 直接執行時行為相同；`Upgrade-OEP.ps1` 直接執行時改為說明需重新安裝。資料目錄不動。[決策紀錄](DECISIONS.md)
- [x] 安裝精靈偵測到以系統管理員身分執行時，先顯示擁有者指定的警告，預設「取消」；靜默安裝只寫紀錄；可攜版 `Install-OEP.ps1` 在主控台詢問，直接按 Enter 取消。
- [x] 說明頁 `docs/help/troubleshooting/reinstall-oep.md`（en、zh-TW）。
- [ ] 1.0.65 發行後，在測試電腦重現回報情境：安裝後手動刪除版本資料夾，再執行同一個安裝檔，確認重新安裝並建立捷徑。
- [ ] 以系統管理員身分執行的實際原因只靠程式推斷（同一帳號：安裝啟動的內建 Gateway 會維持系統管理員權限；不同帳號：裝進管理員的設定檔）。請回報同事確認當時是否輸入了另一個管理員帳號的密碼。

### SDE 週報信件：每位成員的分段橫條圖（2026-12-16，擁有者核准 1.0.65，分支 `t3/weekly-member-chart`）

- [x] Outlook 週報草稿改成 AEP 的版面：先列每位成員的 ticket 數；左邊是依儀器分的圓餅圖（標題含「N instrument-tickets from M tickets」、每種儀器的數量與比例），右邊新增「Split per team member」橫條圖（每位成員一條、依儀器分段標數量、條尾標總數、x 軸 instrument-tickets、顏色與圓餅圖相同）。計算方式與 AEP 相同：多儀器的 ticket 每種各算一次，沒有儀器或指派人的計為 Unassigned。純 TypeScript 繪圖，沒有新增套件。合成資料測試 `tests/contract/company-weekly-chart.test.ts`。 [決策紀錄](DECISIONS.md#2026-12-16--sde-weekly-mail-per-member-split-chart-beside-the-instrument-pie-owner-approved-for-1065-branch-t3weekly-member-chart)
- [x] 審查修正（2026-12-16，同分支）：成員與儀器名稱先去頭尾空白並合併連續空白；儀器名稱不分大小寫視為同一種，顯示本週第一次出現的寫法；任何大小寫的 unassigned 都歸入灰色的 Unassigned。圖表對異常數值與數量設上限，避免當機或畫面過大。很小的區段至少佔 1 像素，不會蓋掉相鄰區段。x 軸刻度數字放不下時隔一個顯示。以 # 開頭的長英文名稱不再被誤列為代號；split 為 null 時不畫橫條圖。修正後再補測試：HTML 特殊字元、沒有資料的一週、沒有成員。每項修正都有在舊程式會失敗的測試。
- [x] 第二輪審查修正（2026-12-16）：Unicode 寫法不同（組合字元、全形字 ＳＸ－１００）的同一儀器合併計算；顯示寫法以本週第一張計入的 ticket 為準；成員多到超出單張圖上限時（實際週報不會發生），草稿仍會產生，保留圓餅圖與文字、只省略橫條圖；x 軸線延伸到最長的橫條下方。
- [ ] 擁有者在 1.0.65 公司測試電腦以真實資料產生一次草稿，確認成員名稱在圖中可讀（若名稱是中文，圖中會顯示 #1、#2，完整名稱在圖下方）。

### 助理終端機：子資料夾、300 秒與 cmd 同意卡片（2026-12-16，分支 `t3/terminal-npm`，預定 1.0.65）

- [x] `oep_terminal` 的 `cwd: "folder"` 可指定專案內的 `subfolder`；`..`、磁碟機、UNC、裝置名稱、串流、離開專案的連結與 junction 一律拒絕。 [設計](design/PROPOSAL_TERMINAL_SHELL.md)
- [x] 每個資料夾指令最多 300 秒；工具呼叫在 broker 80 秒期限前回覆 `running` 與目前輸出，同一個呼叫再送一次就接回同一個執行（broker 期限不變）。
- [x] 逾時與失敗回傳目前為止的輸出（已遮蔽）與簡短建議。
- [x] `cmd /c` 範圍：範圍內直接執行，超出範圍跳出「允許一次／拒絕」卡片（桌面與 Telegram 按鈕），提權與下載執行照舊拒絕，交辦與子智能體不會有卡片。 [決策紀錄](DECISIONS.md)
- [x] 擁有者決定（2026-12-17）：「PowerShell 一律跳卡片，Outlook 技能例外」。直接執行 PowerShell 及其他 shell／腳本程式一律跳卡片；只有 Outlook Skill 內建的 `oep-outlook-draft.ps1`（實際路徑與內容需與 OEP 提供的一致，參數照 Skill 寫法）不需卡片。 [決策紀錄](DECISIONS.md)
- [x] 審查修正：`cd` 失敗後 `&`／`||` 的資料夾、cmd 內建指令的 `,` `;` `=` 分隔、參數以實際路徑檢查、附在選項後的路徑、裝置名稱加多重副檔名、執行中輸出整段重新遮蔽、卡片綁定專案資料夾、Telegram 問題保留指令結尾與資料夾、啟動前重新檢查子資料夾、回合結束等指令真正結束。
- [x] 第二次審查修正：終端機指令不再執行目前資料夾中的程式（`NoDefaultCurrentDirectoryInExePath`）；Outlook 例外改為執行 OEP 安裝的那份腳本；`@檔案`、`key:路徑`、`file://` 與附在選項後的路徑都檢查；更多會執行其他指令的 Windows 程式一律跳卡片；Unicode 破折號視同 `-`；引號內的 `^`、`!` 與 `/p:x` 這類參數不再多跳卡片。 [決策紀錄](DECISIONS.md)
- [x] 第三次審查修正：`git+file://` 等複合 scheme 視同 `file://` 跳卡片；終端機指令的 PATH 只保留絕對路徑；cmd.exe 一律加 `/d`（不執行登錄檔 AutoRun）。 [決策紀錄](DECISIONS.md)
- [ ] 另案：`scripts/phase0/fetch-pins.ps1` 在 Windows PowerShell 5.1 會失敗（第 46 行 `ConvertFrom-Json -AsHashtable` 只有 PowerShell 7 支援），目前需用 `pwsh` 執行；改成 5.1 也能跑，或在腳本與文件中註明需要 pwsh。
- [ ] 1.0.65 實機驗證：公司測試電腦請助理用 `npm create vite` 建立專案並在 `web` 子資料夾 `npm install`（冷快取），確認不再被 75 秒中斷；刻意請它刪除 `node_modules`，確認跳出卡片。

### 安裝精靈在 Gateway 頁自行開始安裝（2026-12-15，分支 `t3/fix-gateway-page-autoadvance`）

- [x] 公司測試電腦 1.0.63 → 1.0.64 升級時，Gateway 頁出現約 2 秒後就自己進入「安裝中」。原因：此頁準備背景檢查時畫面卡住約 2 秒，期間排隊的輸入在恢復後被當成按下「安裝」。現在忽略畫面能回應之前排隊的輸入，紀錄寫明離開此頁的方式（安裝／上一步／被忽略的輸入）。原生精靈回歸測試在舊版會失敗、新版通過。 [決策紀錄](DECISIONS.md)
- [ ] 下一次公司版安裝在測試電腦上確認：不碰滑鼠鍵盤時停在 Gateway 頁；若紀錄出現「ignored an Install activation」，回報給技術負責人以追查輸入來源。
- [ ] 後續（不擋發行）：把背景檢查程式的檔案解壓移出 Gateway 頁的畫面執行緒，消除約 2 秒的卡頓。

### KB 階段頁瀏覽器測試偶發逾時（2026-12-11，分支 `t3/kb-sources-teams-regression`）

- [x] `test:e2e:kb-sources` 階段頁測試偶爾在「檢視原始資料」清單等不到 `synthetic-large-note.txt`。原因是測試的競態，不是 Teams 合併改壞產品：測試從 adapter 目錄確認轉換完成就打開面板，但網頁每 400 毫秒才輪詢一次，面板只列出網頁當下已知的檔案。把 `bi.status` 人為延遲 2 秒時，Teams 合併前的 `4f3313b` 4 次全失敗、錯誤相同；main `7c7adf4` 不延遲時 13 次完整執行只失敗 1 次。修正：先等網頁的第 2 階段檔案清單出現該次轉換，再開面板；逾時與斷言都未放寬。延遲 2 秒下修正後 3/3 通過。
- [x] 同一輪驗證時，`test:e2e:outlook` 的設定頁瀏覽器測試整組跑 3 次失敗 2 次（單獨跑 3/3 通過）：重新整理後，測試在網頁取得配對權杖前就打開「設定」；記住的「本機工作台」分頁送出沒有 CSRF 的 host-grants 要求，顯示「無法驗證這次操作」。原因是測試等的 `#open-capabilities` 從不停用，等於沒等。Outlook 與 Teams 設定測試改等 `#connection` 顯示「已連線」；修正後 Outlook 整組 5/5、Teams 2/2 通過。
- [x] 產品邊界情況（擁有者 2026-12-11 核准，1.0.60，分支 `t3/api-wait-for-pairing`）：網頁啟動完成前打開「設定 → 本機工作台」，會因缺少 CSRF 顯示「無法驗證這次操作」，且不會自動重試。已修：共用的 `apps/web/src/api.js` 讓需要權杖的要求先等配對完成（最多 15 秒，逾時或啟動失敗則照舊送出並顯示原錯誤）；不需要權杖的要求、`/api/pair` 與 `/api/bootstrap` 不等待。新增瀏覽器測試 `tests/e2e/pairing-wait-browser.test.ts`（已加入 `test:e2e:browser`），舊程式會失敗。 [決策紀錄](DECISIONS.md#2026-12-11--requests-that-need-the-pairing-token-wait-for-pairing-owner-approved-for-1060-branch-t3api-wait-for-pairing)

### 工作流程執行面板（2026-12-11，分支 `t3/workflow-run-panel-fixes`，預定 1.0.60）

- [x] 使用 LLM Gateway 的智能體預設可在對話中執行所有已安裝的工作流程，勾選框預設勾選，取消即關閉；外部 CLI 模型來源的智能體仍需勾選。試跑、核准與機密規則不變。 [決策紀錄](DECISIONS.md#2026-12-11--workflow-run-panel-default-grant-for-gateway-assistants-run-and-view-remembered-values-optional-week-owner-decision-branch-t3workflow-run-panel-fixes-target-1060)
- [x] 對話指引不再暗示工作流程只能由某個指定智能體使用（原因：授權原本需逐一開啟，只開在一個智能體上）。
- [x] 執行參數依工作流程記在此瀏覽器，下次自動帶入（不記密碼類欄位、檔案／資料夾與「只試跑」）；「儲存設定」顯示「已儲存：欄位」。
- [x] 有預設值的欄位不再必填；公司週報的「報告週次」留空時使用本週。（審查修正：說明文字不再讓欄位變選填，避免「不可留空」被誤判。）
- [x] 已安裝卡片改為「執行」與「檢視」兩個按鈕，執行面板先顯示參數、智能體與執行按鈕，設定收在「設定」；檢視顯示說明、步驟、版本與來源及設定。
- [x] 審查修正（2026-12-11）：新建 Gateway 智能體的工作流程預設全勾、只把擁有者取消的項目存為關閉；記住的執行參數排除更多密碼類欄位與看起來像憑證的值；對話內容與面板的必填狀態一致；英文介面的欄位分隔符號、Telegram 週次說明、390 像素檢查；補上網頁模組清單檢查。 [決策紀錄](DECISIONS.md#2026-12-11--workflow-run-panel-review-fixes-branch-t3workflow-run-panel-fixes-target-1060)
- [ ] 擁有者在 1.0.60 以實際的 SDE 週報 V2 重測：主智能體預設可用、GitHub URL 重新開啟後仍在、週次留空可試跑。
- [ ] 複查留下的小問題（不擋合併）：精靈停在確認步驟時若有新 Workflow 安裝，按「重新載入」後送出會把未顯示過的新 Workflow 記為關閉；舊版已記住、名稱後來才列入排除的純文字值，第一次讀取時仍會帶入，下次儲存才清掉。

### 用檔案離線分享能力（2026-12-11，分支 `t3/offline-capability-file-sharing`）

- [x] Skill、Workflow、MCP 與應用程式可「匯出成檔案」，在同一頁「從檔案匯入」。檔案格式與市集 v2 設計相同（Skill `.zip`、Workflow `.oepflow.json`、MCP `.oepmcp.json`、應用程式 `.oepapp`），格式程式碼放在共用模組 `package-formats.ts`。匯入走原本的同意與核准：Skill 不對任何智能體開啟、Workflow 是草稿、MCP 關閉且未信任並在對話框輸入密鑰。新增 `npm run test:capability-files`（往返、可重現、密鑰不外流、竄改與種類錯誤、中英文瀏覽器測試）與使用說明「用檔案分享能力（離線）」。 [決策紀錄](DECISIONS.md#2026-12-11--offline-capability-files-one-package-format-for-files-and-the-marketplace-owner-request-branch-t3offline-capability-file-sharing)
- [x] 合併 `t3/stream-large-mcp-plugin-export` 後，`reproducibleZip` 改用外掛匯出的 ZIP 寫入器（分支 `t3/marketplace-client-v2`，commit `204692f`）。
- [ ] 把外掛匯出加入 `test:capability-files` 的往返測試（目前由 `test:e2e:agent-plugins-large` 驗證外掛匯出可重現）。
- [x] 設計 Q4 已決（擁有者 2026-12-11）：Skill 套件只在 OEP 之間分享，AEP Host 繼續用 v1 Skill 清單。 [決策紀錄](DECISIONS.md#2026-12-11--owner-answers-to-the-marketplace-package-questions-design-note-8)

### 對話執行列（2026-12-11，擁有者要求，目標 1.0.60，分支 `t3/conversation-running-bar`）

- [x] 訊息框正上方的執行列：對話還有子智能體、交辦、外部幫手或專案協調子工作在執行時，顯示旋轉圖示、「正在執行：N 個子智能體」與名稱（等待確認／許可／排隊會註明），「詳細」捲到並標示卡片，「停止」確認後逐一取消；只有主回合時顯示「主智能體執行中…」，停止沿用「停止處理」。鍵盤提示併入執行列。沒有新增輪詢、權限或時間限制。測試 `npm run test:e2e:running-bar`（中英文），截圖在 `docs/validation/running-bar/`。 [決策紀錄](DECISIONS.md#2026-12-11--running-bar-above-the-composer-owner-request-release-1060-branch-t3conversation-running-bar)
- [x] 審查修正（分支 `t3/conversation-running-bar-fixes-2`）：等待許可的幫手會列出並註明「（等待許可）」，但「停止」不會取消它，確認框另註明請在卡片上回答；只剩等待許可時隱藏「停止」、「詳細」帶到許可問題。主回合「停止」連點不再出現「沒有可停止」錯誤；停止狀態改為每個對話各自記錄；部分取消失敗時錯誤會保留在畫面上。 [決策紀錄](DECISIONS.md#2026-12-11--running-bar-review-fixes-branch-t3conversation-running-bar-fixes-2)
- [ ] 擁有者在 1.0.60 實機確認：用一個會叫外掛子智能體或交辦給 Claude Code／Codex 的提示，看執行列是否出現、名稱是否正確、「停止」是否停下所有項目。

### 專案面板按鈕移到對話標題列（2026-12-10，分支 `t3/move-project-panel-button`）

- [x] 開啟「專案面板」的 ⋯ 按鈕從上方深色列移到對話標題列，緊鄰資料夾按鈕左側，外觀與大小相同；面板改在按鈕正下方開啟、右緣對齊，視窗太矮時退回右上角，不超出視窗。沒有資料夾按鈕時仍在標題列最右側，長標題換行不會擠掉按鈕。更新 `tests/e2e/project-panel-browser.test.ts`（390／1440 像素、中英文）與使用說明。

### 專案對話貼圖失敗（2026-12-09，分支 `t3/fix-project-attachment-upload`）

- [x] 「OEP 無法存取附件儲存空間」（`upload-storage-unavailable`）不再隱藏真正原因：`web-uploads.jsonl`、服務記錄與 Doctor「設定」區會記下失敗類別（`uploadIssue`，例如 `probe-timeout`、`unsafe-path`、`eperm`、`sqlite-ioerr`）、步驟（`uploadStage`：folder／write／verify／record）與對話種類（`uploadScope`：main／assistant），不含路徑或檔名。新增 `tests/e2e/project-attachment-upload.test.ts`：Claude Code 專案協調者／審閱模式、Gateway 專案、無專案的 Claude Code 與主智能體貼圖都能附加，資料夾路徑含空格。 [決策紀錄](DECISIONS.md#2026-12-09--attachment-upload-failures-in-project-conversations-diagnose-before-guessing)
- [ ] 找出擁有者 1.0.55 上的實際原因：以合成資料重現 11 種情境都成功，無法重現。請擁有者在 1.0.56 重現一次後提供 Doctor 問題報告（或 `web-uploads.jsonl` 最後一行），依 `uploadIssue`／`uploadStage` 修正。同時追查「刪除新對話時 OEP 卡住」是否同源（同步的 Windows 路徑檢查可能卡住服務）。

### OpenCode 忙碌提示（2026-12-09，分支 `t3/opencode-busy-notice`）

- [x] 無法確認的 Gateway 回合連續 60 秒得不到 OpenCode 回應時，才顯示「OpenCode 忙碌中，正在等待回應…」，改用警示色（非紅色錯誤）與 `role="status"`；以獨立欄位 `noticeDetail`（`turn-opencode-busy`）傳給網頁，原本的核對與停止邏輯不變。補上可注入時鐘的契約測試與中英文瀏覽器測試。 [決策紀錄](DECISIONS.md#2026-12-09--opencode-busy-a-calm-status-after-a-minute-not-a-red-error-owner-decision)
- [ ] Find why OpenCode stops answering for 25 s+ during long conversations (needs a colleague's Doctor support bundle; check whether `turnSettlement`/`latestMessages` read too much of long transcripts).

### 1.0.54 外掛實測修正（2026-12-08，分支 `t3/fix-1054-plugin-acceptance-bugs`）

- [x] 幫手在還不存在的資料夾裡新增檔案時，不再回報 `project-folder-conflict`。提案時記下缺少幾層資料夾，套用時經同一條安全寫入路徑建立，復原時再移除空資料夾。基準後才出現或被換成檔案的資料夾仍算衝突。套用失敗時保留幫手回覆，錯誤顯示在回覆下方。
- [x] 外掛與沙箱工作程序（含 Workflow、沙箱 Python、BI）的 `LOCALAPPDATA`、`TEMP`、`TMP` 改指向該次 AppContainer 設定檔的資料夾。隔離測試環境改了這三個變數時，不再回報 `isolation-unavailable`；隔離檢查沒有放寬。
- [x] 從檔案安裝的預覽顯示套件 SHA-256（中英文）。
- [x] 「在終端機執行」沒反應：實測用網頁腳本呼叫 `click()`，按鈕依設計忽略非真人點擊。真人點擊可正常執行，未改產品，補上幫手回覆多行指令的瀏覽器測試（`test:e2e:external-helpers`）。之後的實測請用真實滑鼠或鍵盤事件。
- [x] 綁定專案的幫手回合在 OEP 的英文說明後，加一行要求以擁有者訊息的語言回覆。
- [ ] 重跑 1.0.54 外掛實測（Gateway 與 Claude Code 兩輪），確認以上修正。

### 專案智能體預設可協調（2026-12-07）

- [x] 綁定專案資料夾的智能體預設可以交辦工作給同專案的智能體與外部幫手；擁有者在「觸發」分頁關閉後仍會保留。Web migration 044 新增 `agent_orchestration_choices`，舊表的列不再讀取，回退時保持原樣。 [決策紀錄](DECISIONS.md#2026-12-07--folder-bound-assistants-orchestrate-by-default)
- [x] 無法交辦時說明原因與解法：協調關閉、對話使用外部幫手（需切回 LLM Gateway）、幫手未安裝、未登入、未啟用或資料夾唯讀。「sub agent」、「subagent」、「子智能體」與「委派」都會帶出交辦工具。
- [x] 主分支 `72950da` 的 `test:e2e:delegation`「Telegram Main and BI route durable notices」失敗（Specialist must reach the Gateway）。2026-12-09 已修正：交辦時改從中央 Web 資料庫讀取助理的模型來源。 [決策紀錄](DECISIONS.md#2026-12-09--telegram-main-delegates-again-read-assistant-settings-from-the-central-store)
- [ ] 主分支 `72950da` 的一般主智能體回合系統提示為 3,504 估計 token，超過預算 2,972，`npm run test:e2e:prompt-budget` 在主分支本身就失敗。需另行決定縮減或附理由調整基準。

### 對話模型選單（2026-12-07）

- [x] 在輸入區以提供者、搜尋、收藏、快捷鍵及可用的推理強度選擇對話模型。支援繁中、英文及窄版畫面。助理設定可指定日後對話的預設值。
- [x] 重新檢查提供者時刷新模型資料，並用合成 CLI 驗證模型選擇傳給各提供者。 [模型使用說明](help/usage/settings-providers.md) · [決策紀錄](DECISIONS.md#2026-12-07-store-picker-choices-with-the-conversation)

### Gateway 離線時使用 OEP（2026-12-07）

- [x] 首次啟動直接進入工作台，Gateway 設定從模型提供者開啟。Gateway 未設定或連線中斷時仍可開啟設定、專案、Doctor 和說明。
- [x] 對話輸入區可一鍵切換至已啟用且登入的幫手，或開啟模型提供者。空白對話第一則訊息前可選擇模型。
- [x] 合約涵蓋 Main 和其他助理送出幫手回合並讀取 OEP 說明與即時狀態。 [使用說明](help/usage/gateway.md) · [決策紀錄](DECISIONS.md#2026-12-07-keep-the-workbench-usable-without-the-gateway)

### Antigravity 外部幫手（2026-12-07）

- [x] 確認 Google 支援並允許第三方使用官方 CLI 的無介面模式與 ACP。完成 Windows 唯讀檢查及 OEP 權限對照。 [提案](design/PROPOSAL_ANTIGRAVITY_HELPER.md) · [決策紀錄](DECISIONS.md#2026-12-07-evaluate-the-official-antigravity-cli-for-external-helpers)
- [x] 安裝官方 Windows CLI `1.5.25` 並重查隔離設定檔的登入狀態。ACP 回報需要驗證，無介面模式未取得模型結果。已記錄啟動寫入的位置與檔案。 [實測紀錄](design/PROPOSAL_ANTIGRAVITY_HELPER.md#isolated-sign-in-follow-up-2026-12-07)
- [x] Gemini CLI 卡片偵測到 Code Assist 停用錯誤時，提供 Google 的 Antigravity 移轉說明與 AI Studio 連結。
- [x] 接入官方 ACP，使用 OEP 專用設定檔、登入終端機、無提示狀態檢查與每則訊息的新工作階段。新增雙語設定與合成 CLI 驗證。 [使用說明](help/usage/settings-providers.md#antigravity) · [決策紀錄](DECISIONS.md#2026-12-07-use-an-oep-owned-antigravity-acp-profile)
- [ ] 擁有者在隔離的 OEP 開發資料目錄完成登入，再用合成提示驗證官方 CLI 的回覆、命令封鎖、工作副本外寫入限制與網頁存取限制。

### Gemini CLI API 金鑰（2026-12-07）

- [x] 雙語設定支援儲存、輪替和移除 Gemini API 金鑰。使用 Windows 認證管理員，並以存放的金鑰、環境變數和 Google 登入為優先順序。
- [x] 本機狀態檢查、停用個人 Google 登入的錯誤提示，以及合成 CLI 與雙語 Chromium 測試。 [使用說明](help/usage/settings-providers.md#gemini-cli) · [決策](DECISIONS.md#2026-12-07-save-gemini-cli-api-keys-in-windows-credential-manager)
- [x] 關閉對話服務前等待 Windows 幫手程序識別查詢完成，避免查詢回呼讀取已關閉的資料庫。金鑰與工作副本復原的端對端測試連續通過五次。
- [ ] 使用 Google AI Studio 的實際金鑰確認模型請求成功。

### 專案主機、Git 與子智能體（2026-12-07）

- [x] 在專案對話加入雙語面板，提供本機與檔案總管、分支與差異、推拉及 Git 初始化，以及即時的委派紀錄。
- [x] 沿用專案資料夾的身分驗證、ACL 與寫入鎖，並覆蓋分支切換、推拉、主機及委派端點的合約測試。 [使用說明](help/usage/projects.md) · [決策](DECISIONS.md#2026-12-07--project-host-git-and-delegated-runs-in-chat)
- [x] 使用 Chromium 驗證兩種語言在 390 和 1440 像素寬度的畫面，包含鍵盤操作、差異檢視及即時委派狀態。
- [x] 保留系統及全域 Git 篩選器、提交前確認檔案清單、排除 `.oep/`、取消排隊或執行中的 Git 操作，並以裸儲存庫驗證推送。

### 切換 AI 時共用對話記憶（2026-12-07）

- [x] 幫手無法接續自己的工作階段時，把先前對話（各來源的訊息與回覆、委派結果）依序加註來源後放在訊息前；能接續時只補上它沒看過的回合。只傳文字，套用既有遮蔽，上限 60,000 字並註明未帶入的則數。 [決策](DECISIONS.md#2026-12-07--share-conversation-memory-when-the-owner-switches-ai)
- [x] Gateway 回合的歷史依原順序帶入幫手的問答，遵守既有歷史視窗設定。
- [x] 幫手回合的「進階」顯示「已帶入先前對話：N 則」，雙語。合成 CLI 端對端與合約測試涵蓋 Gateway→Codex、Codex→Gateway→Codex、幫手→Gateway、大小上限、密鑰遮蔽與 Gateway 網址及金鑰。
- [x] 擁有者決定放寬「引用 Gateway 回覆給幫手」的既有限制（2026-12-07）：引用內容改用與交接相同的遮蔽，不再整則拒絕（見 DECISIONS）。
- [x] 公司版不在交接與引用加上內部網址遮蔽（擁有者 2026-12-07：「不要遮蔽」）。
- [ ] 在安裝版 OEP 以實際 Gateway 與 Codex 走一次切換流程並確認「進階」顯示。

### 多來源知識庫（2026-12-05）

- [x] 新增可與 BI 知識庫並存的 `oep.kb-sources` 套件，沿用既有轉檔、卡片、審核、證據、基準測試與問答。
- [x] 提供本機資料夾、OneDrive 同步的 SharePoint 與 Git 來源，以及明確匯入與重新匯入。現有 Git 訂閱升級後保留最後驗證的靜態版本。
- [x] Windows 公開版 ZIP 含兩個外掛。多來源合約 5 項、凍結訂閱合約 1 項、升級允許清單與終端機合約共 32 項、雙語 Chromium 1 項、BI 轉檔合約 28 項及品質測試 9 項通過。SDK 指紋及雙語字串檢查通過。掃描 0 筆。
- [ ] 完整 Windows 相容性關卡。初次完整合約執行 925 項通過、31 項失敗、2 項取消、1 項略過。既有 BI 瀏覽器測試 2/15 項通過。1.0.49 基準版和此分支在隔離測試環境均出現既有 BI 工作程序的 `isolation-unavailable`。
- [ ] 整合 OEP 知識庫服務的認證、儲存庫和分支探索、事件重播與自動啟用。

[設計](design/PROPOSAL_KNOWLEDGE_SOURCES.md) · [決策](DECISIONS.md#2026-12-05-keep-multi-source-knowledge-authoring-in-a-second-plugin)
### 受管理知識庫服務（2026-12-05）

- [x] 建立獨立 Windows Node 工作區套件，固定 Gitea 版本與雜湊，提供成員權杖、Git、分支 API、SSE、推送掃描、稽核及備份還原。 [操作手冊](design/KB_SERVER.md)
- [x] 支援區網 HTTPS 與獨立 Cloudflare 通道入口。兩個入口共用成員權杖。使用區網代理測試具名通道的轉發行為。 [決策紀錄](DECISIONS.md#2026-12-05-run-the-managed-knowledge-server-on-lan-and-cloudflare)
- [ ] 取得擁有者核准後，設定主機與服務帳號、註冊服務、配置獨立 DNS 與具名通道，並在區網及外網各驗證 Git 與 SSE。
- [ ] 桌面端依來源設計執行 OneDrive 快照匯入、凍結既有通用 Git 訂閱及受管理知識庫的即時索引。 [來源設計](design/PROPOSAL_KNOWLEDGE_SOURCES.md)
- [x] 2026-12-07 依擁有者回饋改為「連線碼」：建立表單先選來源類型；管理員在伺服器按兩下 `產生連線碼.cmd` 取得一組連線碼（含位址、服務識別碼、憑證指紋與成員權杖），私下傳給使用者貼上即可連線。手動輸入改放「進階」，可只填 IP（預設連接埠 3180）。 [操作手冊](design/KB_SERVER.md#connect-codes) · [決策紀錄](DECISIONS.md#2026-12-07--connect-to-the-knowledge-server-with-one-connect-code)
- [x] ~~伺服器操作員重新執行 `kb-server deploy <安裝目錄>` 取得連線碼啟動器並驗證連線碼流程。~~ 2026-12-07 由市集帳號登入取代，連線碼已移除。
- [x] ~~連線碼加入 Cloudflare 通道位址。~~ 2026-12-07 由市集帳號登入取代；外網成員輸入通道位址即可以市集帳號連線。
- [x] 2026-12-07 依擁有者決定改用市集帳號登入知識庫服務：任何啟用中的市集帳號都能使用，停用即失去存取；完整移除連線碼（格式、CLI、啟動器、欄位、訊息與測試）。表單只需伺服器位址；未登入市集時先開市集登入再自動繼續。伺服器以 `POST /v1/auth/marketplace` 向市集 `/v1/member/me` 核對工作階段，對應成員並發 12 小時權杖（每台裝置各一，最多 8 個），每次登入寫入稽核。用戶端到期前與 401 時自動續用；首次連線信任並記住憑證，更換時需按「信任新憑證」。舊權杖連線可用到失效為止，之後一鍵以市集帳號重新登入。 [操作手冊](design/KB_SERVER.md#members-sign-in-with-their-marketplace-account) · [決策紀錄](DECISIONS.md#2026-12-07--sign-in-to-the-knowledge-server-with-the-marketplace-account)（2026-12-08 起改用一次性登入票與 2 小時權杖，見下一項）
- [x] 2026-12-08 審查第 1 輪：OEP 不再把市集工作階段送給輸入的位址，改向市集要一次性、綁定知識庫位址的登入票（60 秒），知識庫依自己設定的區網／通道位址兌換；位址不符回 421，Quick Tunnel 回 501。權杖改 2 小時、到期前 15 分鐘與 401 時更新，續期有自己的逾時。進行中的 Git 傳輸跨過到期仍完成，事件串流每 20 秒核對權杖並在到期時結束後以新權杖重連。停用帳號最遲約 2 小時又 60 秒失去存取；立即停止＝市集停用＋`kb-server member revoke`。成員名稱在鎖內決定；訂閱列可按「信任新憑證」。 [決策紀錄](DECISIONS.md#2026-12-08--identity-tickets-instead-of-the-marketplace-session)
- [ ] 維運：在知識庫服務設定（WinSW 的 `OepKnowledge.xml`，或公司安裝程式產生的服務設定）加入 `OEP_KB_MARKETPLACE_ORIGIN=<市集會員 API 的 HTTPS 位址>`；市集憑證不受 Windows 信任時（自簽或公司內部憑證機構簽發）再加 `OEP_KB_MARKETPLACE_FINGERPRINT=<SHA-256 指紋>`，或設 `NODE_EXTRA_CA_CERTS`。確認 `OEP_KB_LAN_ORIGIN`／`OEP_KB_TUNNEL_ORIGIN` 就是成員輸入的位址。以新版重新執行 `kb-server deploy <安裝目錄>`（會刪除舊的連線碼啟動器檔案）並重啟服務。公司安裝程式不在本 repo，需同樣加入這兩個設定。
- [ ] 部署後在安裝版 OEP 以真實市集帳號驗證：登入市集 → 輸入知識庫位址連線 → 顯示指紋 → 訂閱即時更新；在市集停用該帳號後確認無法再取得登入票，並在約 2 小時內失去存取；`member revoke` 後立即失去存取。
- [x] ~~建議市集維護者讓 `/v1/member/me` 拒絕停用帳號或回傳帳號狀態。~~ 2026-12-08 由一次性登入票取代，知識庫不再呼叫 `/me`。
- [x] 2026-12-08 審查後續：知識庫拒絕新登入票時不再每 30 秒重試，訂閱停下並提示「知識庫與 OEP 可能使用不同的市集」，按「以市集帳號重新登入」後恢復；市集 5xx／斷線顯示為離線，只有 404／405 才顯示「市集尚不支援」；提前更新失敗後 2 分鐘內不再向市集要票；伺服器在兌換前檢查 Gitea、啟動時檢查區網／通道位址；文件寫明首次連線遭中間人攔截的已接受風險。 [決策紀錄](DECISIONS.md#2026-12-08--identity-tickets-follow-up-review-fixes)
- [ ] 相依：市集分支（commit 6411d20b）提供 `POST /v1/member/tickets/identity` 與 `/redeem`，契約已定稿並已在用戶端、伺服器與測試替身實作。發佈前需市集部署該版本；舊版市集會顯示「市集尚不支援」。

### 專案文件第一階段（2026-12-04）

- [x] 使用架構、計畫、任務、決策及交接五份文件，支援每個實體專案設定文件資料夾、版本檢查、Git 本機排除、月檔與決策年檔。
- [x] 依核實的執行結果寫入交接，提供內部助理的結構化更新工具與唯讀歷史查詢，保留外部幫手的來源邊界。
- [x] 提供繁中及英文文件頁籤、對話差異、衝突後保留草稿、新會話續做及原會話入口。
- [x] Windows 合約共 917 項，916 項通過，1 項桌面登入測試依既有條件略過。升級與精簡候選版相容性檢查通過。Chromium 專案文件 3 項、建置助理對話 1 項、專案終端機 5 項通過。敏感資料掃描 0 筆。
- [ ] 第二階段另評估 Gateway 摘要、同專案內部子助理傳遞，以及可供外部幫手使用的公開交接。

### Windows 背景工作與防毒軟體回報（2026-12-04）

- [x] 內建 Gateway 改用 SSPI 續期，保留缺少 pywin32 時的已封裝 PowerShell 指令碼。依原始 HTTPS 網域與連接埠驗證重新導向。
- [x] 發行檔預先建置 WinHTTP 與 Windows Job 輔助程式，執行前核對雜湊。背景工作不再使用編碼命令或 Bypass。
- [x] 在設定、啟動與安裝紀錄中區分安全軟體阻擋與缺少 Kerberos 票證，並提供英文及繁體中文訊息。 [啟動清單](validation/2026-12-04-windows-shell-inventory.md)
- [ ] 在受影響的公司電腦重跑安裝及即時網域登入，確認 SONAR 判定與網域驗證。
- [x] 背景使用的 Windows 憑證與資料夾 ACL 不再編譯 C#。原訂「移至發行時建置的元件」作廢，改由隨附 Python 直接呼叫 Windows（見下一節）。

### 移除 OEP 自建的未簽章程式（2026-12-04，分支 `t3/no-unsigned-helpers`，預定 1.0.46）

[決策紀錄](DECISIONS.md#2026-12-04-no-programs-or-libraries-of-oeps-own-the-windows-helpers-run-on-the-bundled-python)。公司防毒（Symantec）隔離了 `oep-job-helper.exe`，升級因此中止。OEP 沒有程式碼簽章憑證，所以不再出貨或建置任何自己的執行檔與程式庫，也不在背景編譯 C#。

- [x] Windows Job 操作（專案資料夾指令、互動終端機、外部幫手、Job 成員查詢與結束、啟動許可、寫入閘）改由 `scripts/windows/oep_job.py` 以隨附 Python 的 ctypes 呼叫 kernel32，模式、參數與結束代碼與原程式相同。
- [x] 執行階段監督程式（`runtime-job.py`）、外掛沙盒包裝（`plugin-job.py`，AppContainer）、系統 Proxy 與 SSPI 幫手（`system-proxy-helper.py`）、認證管理員（`oep_credentials.py`）與專案資料夾設定檔名稱（`windows_project.py`）全部改用 Python。內建 Gateway 在自己的程序內讀取 WinHTTP。
- [x] 刪除 `oep-job-helper.exe`、`oep-system-proxy.exe` 的建置步驟、C# 原始碼、會載入或編譯它們的 PowerShell 包裝指令碼，以及資料夾 `job-helper` 快取與其權限檢查。升級後啟動時移除舊快取；備份仍略過該資料夾。
- [x] 發行建置加入執行檔允許清單檢查（`scripts/release/binary-allowlist.mjs`）：封存檔內每個 `.exe`、`.dll`、`.node`、`.pyd`（以及內容為 PE 的檔案）都必須是已固定雜湊的第三方檔案，否則建置失敗。1.0.46 桌面版共 128 個，全部在清單內。
- [x] 測試：`windows-job-helper.test.ts`、`no-unsigned-code.test.ts`、`system-proxy.test.ts`、Gateway Python 測試；既有專案寫入、終端機、助理終端機與外部幫手合約的斷言不變（只把啟動 `project-terminal.ps1` 改為啟動 Python 包裝）。唯一改變語意的測試：Job 查詢沒有回應時，原本「改問 PowerShell」，現在「再問一次」。
- [ ] 尚未處理（由擁有者手動啟動，1.0.45 在公司電腦未被警告）：安裝程式的進度列、精靈頁讀取已存 Gateway 位址、安裝與升級的壓縮檔讀取器，以及「附加資料夾」對話框，仍用 `Add-Type` 編譯 C#。
- [ ] `OEP.exe`（改寫名稱與 fuse 的 Electron）與安裝程式本身仍未簽章，需程式碼簽章憑證才能解決。
- [ ] 在公司電腦確認 Symantec 對「python.exe 執行 Job／認證管理員呼叫」沒有新判定。判斷方式：防毒紀錄是否點名 `python.exe` 或 `scripts\windows\*.py`，以及 OEP 記錄檔的 `OEP job helper did not answer:`。
- [ ] 效能後續：Job 查詢改用常駐幫手程序（目前每次查詢啟動一次 Python）。
- [ ] 本輪未跑完整 `npm test`（依指示由技術負責人執行）。

### 對話開啟 SDE 週報（2026-12-04）

- [x] 區分工作流程未匯入、待安裝、尚未授權及對話工具無法使用，引導使用者到能力頁處理。週報 Skill 禁止用舊對話補寫報告。
- [x] 用合成資料驗證主智能體能在知識庫可用時優先開啟兩版週報的表單，並保留原有執行及審核流程。 [決策紀錄](DECISIONS.md#2026-12-04-open-the-sde-weekly-report-form-from-chat)

### 在對話試跑工作流程（2026-12-04）

- [x] 在成功建置或修訂後提供「試跑」，也能請助理開啟表單。沿用工作流程的型別欄位、已提供的參數和既有的預覽執行方式。
- [x] 在對話顯示步驟、輸出、可下載檔案及錯誤原因。重新載入後保留結果，助理可以根據紀錄說明或協助下一輪修訂。試跑成功後可沿用「核准並安裝」。 [決策紀錄](DECISIONS.md#2026-12-04-test-workflow-drafts-in-web-chat)

### 在對話顯示工作流程修訂結論（2026-12-04）

- [x] 將工作流程草稿的檢查、試跑、組裝與程式修改測試結果保存在對話回合。網頁在進行中及重新載入後顯示每輪與最終結論，支援繁體中文和英文。共用的 Telegram 對話工具同步更新進度。
- [x] 更新隨附的 Workflow builder Skill。合成測試涵蓋失敗後修復、修復次數用完和瀏覽器重新載入。 [決策紀錄](DECISIONS.md#2026-12-04-show-workflow-revision-conclusions-in-chat)
- [x] 登入重新導向改為可跟隨到同一上層網域（上游主機名稱最後兩段）下的身分識別服務主機，每個主機各自執行 Negotiate；新增 `redirect_blocked` 與 `negotiate_not_offered` 錯誤碼（hotfix `t3/hotfix-signin-redirect`）。 [決策紀錄](DECISIONS.md#2026-12-04-follow-gateway-sign-in-redirects-to-the-sibling-identity-provider)
- [ ] 在公司電腦以含此修正的版本執行 `refresh-token --force`，確認 `klist` 出現身分識別服務主機的 `HTTP/` 票證且 token 續期成功。
- [x] 安裝時遭防毒隔離的輔助程式（`vendor/oep/*.exe`）改為記錄後略過；存在但被改動的發行執行檔仍停止安裝，訊息以中英文指出安全軟體。 [決策紀錄](DECISIONS.md#2026-12-04-survive-endpoint-protection-during-setup-helpers-tar-names-and-the-gateway-runtime)
- [x] 發行 ZIP 檔名限定 ASCII（兩份中文檔名指南改名），建置時以 Windows tar 列出檢查，避免退回 .NET 解壓縮。
- [x] Gateway 執行環境替換失敗時保留並還原舊執行環境，安裝紀錄寫出失敗步驟、錯誤碼與檔案。
- [ ] 在裝有端點防護的公司電腦以新版安裝程式重跑 1.0.41 升級，確認解壓縮走 tar、紀錄出現具體的 runtime 失敗步驟（若仍失敗），且舊版可繼續使用。
- [ ] 將背景使用的 Windows 憑證與資料夾 ACL 輔助程式移至發行時建置的元件（`Invoke-OEPMcpCredentials.ps1`、`Invoke-OEPProjectSecrets.ps1`、`project-folder-acl.ps1`）。
### 1.0.44 安裝程式與桌面啟動現場回報（2026-12-04）

- [x] 備份略過可重建快取，複製時產生檔案雜湊，在資料遷移前驗證備份，保留 SQLite WAL 及回退資料。
- [x] 安裝紀錄無法寫入時短暫重試，安裝失敗仍顯示實際原因。曾啟用區域網路且規則查詢失敗時，完成頁顯示防火牆提醒。
- [x] Gateway 選項先顯示預設值，預檢完成後可更新尚未手動選取的選項。桌面先顯示啟動進度，背景連線並查驗模型。
- [x] 審查修正涵蓋既有 Gateway 的啟動狀態、預檢前按下「安裝」時保留模式、精靈焦點、安裝錯誤紀錄、備份檔案時間及舊版區域網路使用紀錄。 [決策紀錄](DECISIONS.md#2026-12-04-preserve-gateway-selection-and-startup-state-after-installer-review)
- [x] 合成 Windows 驗證通過 69 項桌面合約、6 項 Gateway 端對端、備份與還原 1/1、發行 ZIP 安裝 1/1，以及全新 ZIP 的升級與回退 7/7。原生精靈確認預檢較慢時仍可選擇 Gateway，且保留已手動選取的項目。
- [ ] 完整 `npm test` 的隔離重跑結果為 818 項通過、14 項失敗及 1 項略過。卡住的 Gateway 設定測試程序結束後，單獨重跑 12/12 通過。Gateway 憑證與執行環境合約在 Python 短路徑重跑後合計 74 項通過及 1 項略過。兩項工作流程失敗在 `da99aa2` 重現。
- [x] 審查修正後，桌面合約 71/71、Gateway 合約 90 項通過及 1 項略過、Gateway 端對端 7/7、原生精靈 5/5、備份與還原 1/1、全新 ZIP 安裝 1/1。使用獨立維護鎖重跑全新 ZIP 的升級與回退，7/7 通過。標準維護鎖的第一次測試等候 PowerShell 逾時，重試則遇到共用維護鎖使用中。
- [ ] 審查修正後的完整 `npm test` 為 833 項通過、5 項失敗及 1 項略過。4 項工作流程失敗在 `da99aa2` 重現，另 1 項 Python 位元組碼測試可以在較短的資料路徑通過。
- [ ] 在公司電腦使用同一份側載設定和資料重新量測各安裝階段、停止服務至重新開啟的時間，以及 Gateway 就緒至顯示「已驗證」的時間。 [決策紀錄](DECISIONS.md#2026-12-04-keep-setup-responsive-and-connect-the-gateway-after-the-desktop-opens)

### BI conversion Skill, assistant and project authoring (2026-12-04)

- [x] Trace current conversion, plugin host, assistant and evidence paths. Write the [design proposal](design/PROPOSAL_BI_CONVERT_SKILL_AGENT.md). [Decision record](DECISIONS.md#2026-12-04-bi-conversion-choices-and-project-authoring)
- [ ] Resolve the owner's open questions and agree on synthetic conversion quality criteria and release phases.
- [ ] After design approval, implement the bundled conversion Skill, source/Markdown comparison, custom packages and Gateway/helper selection. Verify coverage, media links, evidence and legacy citations through re-convert, cancellation, upgrade and rollback.
- [ ] Move domain settings authoring into OEP projects and retire the settings chat after the project round trip passes. Verify script-package publishing when the Marketplace contract supports preserving the package bytes.

### 1.0.43 安裝程式、Gateway 與助理設定現場回報（2026-12-03）

- [x] 安裝精靈先顯示預檢狀態，並記錄原生頁面、PowerShell 啟動和各預檢階段的耗時。更新「安裝」按鈕的 Enter 與空白鍵提示。 [決策紀錄](DECISIONS.md#2026-12-03-keep-setup-responsive-and-apply-gateway-choices-in-1043)
- [x] 升級沿用有效的內建 Gateway 權杖。OEP 啟動或由安裝程式重新開啟時立即檢查就緒狀態。以合成 Gateway 驗證模型清單與「已驗證」。
- [x] 智能體從外部幫手切回 Gateway 後，既有對話的下一輪使用新選的模型。以 Chromium 驗證 Claude Code、m1 及切回 Claude Code。
- [x] 插入目前工作的訊息改為下一輪時，更新訊息標籤並在對話中保留。以 Chromium 驗證中英文。
- [x] 隔離驗證通過 67 項桌面合約、70 項 Gateway 合約、6 項 Gateway 端對端、2 項 Chromium 助理設定測試及 Chromium 路由測試。隨附 Gateway 的登入與權杖沿用測試另行通過。原生精靈驗證預檢失敗、逾時、焦點 Enter 和未確認不前進。
- [ ] 完整 `npm test` 為 802 項通過、7 項失敗及 1 項略過。四項工作流程隔離失敗均在 1.0.43 基準重現。其餘三項參照檔案及資料夾授權測試改用隔離的測試程式根目錄及使用者資料夾後通過。
- [ ] 使用公司端的新版安裝紀錄重測空白頁、預檢最慢階段及 Gateway 驗證時間。
- [x] 修正 1.0.43 審查回報，包括到期前續期、保留啟動中的 Gateway、安裝狀態超時、監看退避、精靈預設順序、失去上游設定的權杖、啟動時重新載入設定，以及 Telegram 與排隊回合的模型選擇。 [決策紀錄](DECISIONS.md#2026-12-03-preserve-gateway-selection-and-renew-credentials-after-the-1043-review)
- [x] 審查後隔離驗證通過 68 項桌面合約、73 項 Gateway 合約、6 項 Gateway 端對端及 3 項 Chromium 測試。隨附 Gateway 測試驗證首次登入、修復沿用權杖及遺失上游設定後重新登入。完整 `npm test` 為 811 項通過、4 項失敗及 1 項略過，失敗項目均為在 1.0.43 基準重現的工作流程隔離問題。
- [x] 以新建的合成 1.0.44 發行 ZIP 通過 Windows 安裝測試（1/1）及升級與回退測試（7/7）。以同一版本的安裝程式驗證原生精靈，預檢畫面在 98 毫秒內顯示，Gateway 選項在 490 毫秒內可用。
- [x] 修正工作台啟動時助理清單先出現、建立專案按鈕仍無法使用的問題。Chromium 測試延遲對話清單回應以驗證啟用順序；Gateway 合約驗證遠端連線啟動時不會等待未選用的內建 Gateway。 [決策紀錄](DECISIONS.md#2026-12-04-publish-workbench-actions-after-restoring-conversations)

### Windows 防火牆視窗擋住安裝核准視窗（2026-12-03）

- [x] 內建 Gateway 的連接埠探測改用 Windows TCP 狀態、連線檢查與 loopback 監聽。保留 4000 已占用時改用 4100–4199 的行為。
- [x] 稽核 OEP/Electron 網路監聽及 1.0.42 安裝提權路徑。新增來源合約和連接埠探測回歸測試。 [決策紀錄](DECISIONS.md#2026-12-03-keep-oep-network-listeners-on-loopback)

### 1.0.42 安裝程式與 Sales 筆記現場回報（2026-12-03）

- [x] Sales 卡片保留對原始轉錄的連結。預算、競爭對手或日期的來源不清楚時，對應欄位留空，轉錄保留 `〔?〕`。 [決策紀錄](DECISIONS.md#2026-12-03-preserve-uncertain-sales-values-and-keep-oep-available-during-setup)
- [x] 安裝精靈完成預檢後在原頁顯示 Gateway 選項，明確啟用「安裝」才開始。套件採較快的解碼方式，升級在停止 OEP 前暫存新版，並記錄解碼及各升級階段耗時。 [決策紀錄](DECISIONS.md#2026-12-03-preserve-uncertain-sales-values-and-keep-oep-available-during-setup)
- [x] 安裝結束時提示公司模型服務尚未登入。模型提供者顯示登入狀態與「必要」標籤。內建 Gateway 就緒後，OEP 自動連線、刷新模型清單及檢查模型。 [決策紀錄](DECISIONS.md#2026-12-03-recover-the-company-gateway-in-the-running-app)
- [x] Windows Gateway 使用系統的 `klist.exe` 檢查網域登入。內建 Gateway 因未登入而停止時，連線測試顯示登入問題及「登入並啟動」。安裝完成頁面與紀錄提供中英文的網域登入復原步驟。 [決策紀錄](DECISIONS.md#2026-12-03-diagnose-missing-windows-company-sign-in-credentials)
- [x] 隔離 Windows 驗證包含原生安裝精靈的未確認前進事件、Sales Telegram 端對端、Gateway 網頁端對端，以及使用新 ZIP 的升級與回退。
- [ ] 在公司電腦重跑啟動套件、Gateway 預檢及升級，依同一次 setup log 比對逾時階段和 OEP 中斷時間。
### 專案檔案即時更新及 Git 差異（2026-12-03）

- [x] 自動更新檔案樹，移除「重新整理」，保留隱藏快取選項。顯示 Git 狀態、變更資料夾及已刪除的路徑。 [決策紀錄](DECISIONS.md#2026-12-03-refresh-project-files-and-show-git-changes)
- [x] 檔案分頁和「變更對照」共用文字差異呈現。合成專案驗證終端機和外部程式寫入、忽略規則、提交後清除刪除標記，以及兩種語言和主題。截圖位於 `.phase0/project-files-git/`。
- [x] 差異回歸涵蓋新增空檔案、非 UTF-8 文字、二進位檔案，以及只變更換行符號的檔案。

### 1.0.41 安裝程式與 Sales 筆記現場回報（2026-12-03）

- [x] 安裝精靈優先預選已儲存的區域網路或遠端模式，其次採用有效的公司設定，再預設僅限本機。全新安裝的預檢逾時時預選僅限本機，並記錄逾時階段。
- [x] 安裝程式查到防火牆規則時，引導使用者到「模型提供者」移除。若無法確認規則是否存在，引導使用者到 Windows 防火牆檢查。
- [x] Sales 筆記依明確標題擷取有效值，辨別會議日期與專案時程，並略過缺值標記與公司網址。視覺處理在 75 秒內保留最多 25 秒調整照片，記錄回退原因，並保留原始照片及 〔?〕。 [決策紀錄](DECISIONS.md#2026-12-03-preserve-gateway-choices-and-tighten-sales-notes-review-fixes)
- [x] 合成驗證涵蓋 60 項桌面合約、11 項工作流程測試及 Telegram Sales 筆記端對端。完整測試與隔離重跑合計 733 項通過、1 項略過。

### Telegram Sales 筆記 / Telegram Sales meeting notes（2026-12-02）

- [x] 新增可安裝的 Sales 筆記工作流程。從已授權 Telegram 收件、重建原意、保存來源與卡片、回覆摘要，並依回覆更正指定卡片。 [決策紀錄 / Decision](DECISIONS.md#2026-12-02-save-telegram-meeting-photos-in-sales-notes)
- [x] 以合成筆記照片及模擬 Gateway 和 Telegram 驗證預覽、相簿分批收件、說明中的客戶與日期、存疑標記、缺值、下載原始來源、傳送者 allowlist 與回覆修改舊卡片。
- [x] Windows 合成驗證 / Windows synthetic gates. Lint 925 個檔案、typecheck 通過、機密掃描 1,782 個檔案零命中、`npm test` 611 通過及 1 項桌面安裝測試跳過。Sales Notes e2e 1/1、Telegram 9/9、Knowledge e2e 5/5、Capabilities e2e 22/22（13 + 9）。Telegram 測試的假 OpenCode 端點已補上既有回合初始化所需的 `prewarm`。
- [ ] 公司 PC 現場驗收 / Live check: test a single photo and a multi-photo album through the selected Gateway vision alias. Check the names and numbers, `〔?〕` markings, empty fields, recorded Windows OCR, and a correction to the intended card.

### 外部幫手原生網路搜尋（2026-12-02）

- [x] 恢復 Codex、Claude Code 和 Gemini CLI 的原生搜尋，確認 Cursor Agent 使用自己的搜尋設定。以模擬 CLI 驗證參數、Claude 網址拒絕規則及工具呼叫後顯示附來源的完整答覆。 [決策紀錄](DECISIONS.md#2026-12-02-restore-native-web-search-for-external-helpers)
- [x] 關卡通過。lint 檢查 905 個檔案，typecheck 通過，`npm test` 582 項通過、1 項跳過，機密掃描 1,760 個檔案零命中。`test:e2e:external-helpers` 的兩個測試段分別通過 20/20 和 8/8，皆使用測試資料目錄與模擬 CLI。
- [ ] 在 OEP 以四個已登入的 CLI 搜尋公開主題並要求附來源，確認聊天與委派都顯示摘要。以 Claude Code 及直接連線的 Gemini CLI 讀取公開網頁，並用合成端點驗證 loopback、私有網段及重新導向的阻擋行為。使用代理伺服器時確認 Gemini 仍可搜尋。

### 1.0.38–1.0.40 現場回報：專案無法刪除 → 改為封存（2026-12-02，分支 `t3/fix-project-deletion`）

- [x] 左側「專案」⋯ 選單與專案設定提供「封存」：隱藏專案、停止進行中的工作與終端機、暫停排程，不刪除資料夾或任何 OEP 紀錄；「已封存的專案」可取消封存。 [決策紀錄](DECISIONS.md#2026-12-02-project-archive)
- [x] 刪除智能體與解除綁定不再等待資料夾權限收回：大型、已刪除或已搬走的資料夾都能處理，權限在背景收回並於下次啟動重試；卡住的外部幫手回合不再讓智能體永遠「忙碌」。
- [ ] 擁有者在安裝版 GUI 走一次：封存專案、確認排程暫停、取消封存後排程恢復且對話與待套用變更都在。
- [ ] 待評估：新增專案時若選擇的既有資料夾很大，授予權限同樣受 8 秒限制（本次只修移除路徑）。
- [ ] 待評估：排程頁是否要標示「因專案已封存而暫停」。
### 內建 Gateway 復原與聊天續答（2026-12-02）

- [x] 修正安裝程式的內建連接埠探測、就緒判定與完成頁。防火牆移除保留可判讀的原因。OEP 選用內建 Gateway 時可自動重啟，並顯示登入、重啟與延後重試的狀態。[決策紀錄](DECISIONS.md#2026-12-02-recover-the-selected-gateway-and-finish-scoped-chat-continuations)
- [x] 保留 OpenCode 輸出續答的原回合授權。用已儲存的答覆與送件紀錄核對結果，讓同一會話的排隊訊息在上游結束後繼續。
- [x] MCP 工具失敗或逾時時，將錯誤送回模型並繼續回答。暫時的會話讀取錯誤會重試。已保存的部分答案與未完成原因會留在聊天中。合成 stdio MCP 端對端涵蓋失敗及逾時各一回合。
- [x] Windows 合成驗證。Lint 905 個檔案、typecheck 通過、機密掃描 1,760 個檔案零命中。合約全套 589 項，其中 584 項在隔離跑次通過，4 項 Windows AppContainer 工作流程測試以原生 Windows 設定檔重跑通過，1 項缺少打包測試資料而略過。Gateway 合約 60 項通過、1 項略過，桌面安裝合約 12/12，聊天與派送 28/28，OpenCode relay 端對端 2/2，Gateway 瀏覽器與型錄 4/4。

### 公司版桌面安裝程式（2026-12-02 擁有者決定）

- [x] 從儲存庫與工作樹外讀取、驗證 Gateway 設定，再嵌入公司版安裝程式。外部同名設定優先，精靈預選設定檔指定的模式。建置摘要分開列出公司版的 SHA-256 與內部發行標示。 [決策紀錄](DECISIONS.md#2026-12-02-build-a-company-edition-of-desktop-setup)
- [x] 手動執行 Gateway CLI 時停用預設的 Python 位元碼寫入，受管理的 Gateway 將快取寫入資料目錄。記錄 tar 退出碼及錯誤，修復 NSIS 目錄中的 CRC 編譯，並以合成 ZIP 量測 .NET 解壓縮時間。 [決策紀錄](DECISIONS.md#2026-12-02-diagnose-windows-zip-extraction-and-keep-gateway-bytecode-in-data)

### 專案檔案串流預覽（2026-12-02）

- [x] 專案檔案預覽上限提高至 50 MiB。PDF 與圖片使用串流；文字最多顯示前 2 MiB，並提示截斷；二進位檔顯示檔名、大小及類型。可從面板開啟原檔。合成 20 MiB PDF 驗證完整串流、Range 與繁中／英文 390／1440 px 版面。路徑跳脫、重新解析點及超過上限的檔案有測試涵蓋。 [決策紀錄](DECISIONS.md#2026-12-02-stream-project-file-previews)
- [x] 驗證結果為 lint 905 個檔案、typecheck 通過、機密掃描 1,760 個檔案零命中、專案瀏覽器測試 1/1。`npm test` 預設並行度下有 1 項 Skill 投影程序數測試失敗。相同測試清單以 8 個程序重跑，581 項通過、1 項預期略過。

### 右側面板顯示 PowerPoint、Word、Excel、CSV 與 Google 連結（2026-12-02 擁有者要求）

- [x] 專案檢視器與對話面板（上傳附件、附加的本機檔案、對話產出的活頁簿）可顯示 .pptx／.ppt（投影片 n／N 換頁）、.docx／.doc、.xlsx／.xlsm／.xls／.csv（工作表分頁、欄字母與列號、顯示值、合併儲存格、凍結列、超過 10,000 列分批顯示並提示）。有 PowerPoint／Word 時用 COM 轉成 PDF；沒有 PowerPoint 時用 OEP 內建的簡化投影片版面；都不行時顯示文字大綱與原因。轉換結果依檔案 SHA-256 快取在資料夾 `office-previews`。 [決策紀錄](DECISIONS.md#2026-12-02-show-powerpoint-word-excel-csv-and-google-links-in-the-right-panel-owner-request)
- [x] 對話答案、知識來源與 BI 來源中的 Google 簡報／文件／試算表／雲端硬碟檔案連結，在面板以 Google 官方嵌入頁顯示，附「在瀏覽器開啟」；未公開分享時清楚說明 Google 會拒絕顯示。分享狀態檢查只連公開位址，維持迴路與私有位址封鎖。
- [ ] 在裝有 Office 與可上網的電腦（已安裝的 OEP GUI）實測：PowerPoint／Word COM 轉 PDF、Excel 將 .xls 存成 .xlsx、真實 Google 公開與未公開簡報的嵌入。本開發機沒有安裝 Office，Google 在測試中以替身取代。
- [ ] 外部助手產出檔（external-files）尚未接上投影片／工作表檢視；上傳附件仍維持 20 MiB 上傳上限。

### 1.0.21 B1-A

- [x] 主機權限登記與本機工作台設定。支援資料夾唯讀、讀寫與 Outlook 草稿權限、到期及撤銷。Workflow 安裝逐項核准。
- [x] Office Workflow 能力與已配對對話工具。Excel 寫回原檔前備份，Excel 寫入與 Outlook 草稿由擁有者確認。
- [x] 預設 Skill 第 5 組、Workflow 建造說明與專案 Python 環境內部鏡像。下載的 wheel 與匯入 wheel 使用相同驗證。
- [x] 合成 Excel、Word、Outlook COM 替身與四種語言和寬度組合的 Chromium 測試。
- [ ] 發行驗收時以隔離資料與合成檔案確認 Excel COM 在支援的 Office 版本上的行為。

### 1.0.24 工作台回報

- [x] 專案檔案右側面板填滿可用高度。Chromium 驗證 390 px 和 1440 px、面板寬度調整、原始碼內部捲動、Markdown、HTML 和圖片預覽。
- [x] 新增「執行工作流程」和「交給智能體」排程動作。前者使用已安裝工作流程的型別化參數，後者沿用智能體的能力。保留舊排程、下次執行時間、執行紀錄和檢查點通知，並以模擬時鐘和雙語介面驗證。 [決策紀錄](DECISIONS.md#2026-12-01-fill-the-project-viewer-and-schedule-workflows-directly)

### 私人知識庫：本機使用與離線檔（2026-12-01 擁有者要求，分支 `t3/local-knowledge-export`）

- [x] BI 建置的發布步驟與審核頁提供「在這台 OEP 使用」「匯出離線檔」「發布」。本機版本不進 Git、不上市集，助理可選用並引用；再次按下以新版本取代；之後按「發布」轉為已發布。 [決策紀錄](DECISIONS.md#2026-12-01-use-a-knowledge-base-in-this-oep-or-as-an-offline-file-without-publishing-owner-request)
- [x] 已核准但未發布的審核可匯出 `.oepkb`（沿用格式 1，固定發布時間）；知識庫頁「匯入知識庫檔案」在另一台 OEP 安裝，竄改的檔案被拒。合成資料的 API 與 Chromium 雙語測試：`tests/e2e/knowledge-local.test.ts`。
- [ ] 擁有者在安裝版 GUI 走一次：BI 建置 → 在這台 OEP 使用 → 助理引用；匯出離線檔 → 另一台 OEP 匯入。
- [ ] RAG（向量）知識庫類型尚未實作；實作時沿用同一條審核與發布路徑即可取得這三個出口。

### 1.0.35/1.0.36 現場回報：本機知識庫與 Workflow 草稿（2026-12-02，分支 `t3/knowledge-workflow-run-fixes`）

- [x] 「在這台 OEP 使用」與匯入離線檔會自動讓主智能體（以及要求建置的助理）可以選用，按鈕下方列出可選用的助理並提供「變更」。 [決策紀錄](DECISIONS.md#2026-12-02-field-report-on-10351036-local-knowledge-is-usable-at-once-and-an-assistants-passing-trial-counts-owner-decisions)
- [x] 本機版本與匯入離線檔的回答、知識庫工具結果與對話工具卡顯示「本機・未發布」。
- [x] 已安裝的知識庫在知識庫頁也有「在這台 OEP 使用」（不另做版本，只讓主智能體可選用）；建置步驟的「發布」對本機版本顯示「本機使用中・未發布」。
- [x] 「匯出離線檔」一鍵下載，面板可再下載一次。
- [x] 助理自己的試跑通過就算預覽：「核准並安裝」可直接按，執行表單預設使用試跑時的對話附件；工作流程自己宣告的確認檢查點照常詢問。
- [x] 驗證（rebase 到 main `bc3e0bf` 後）：lint 881 個檔案、typecheck 通過、`npm test` 548/548、機密掃描 1,734 個檔案零命中、`test:e2e:knowledge` 5/5、`test:e2e:bi-plugin` 15/15；rebase 前：`test:e2e:builder` 15/15、`test:e2e:sales-orders` 20/20、`test:e2e:capabilities` 22/22。`bi-plugin` 的 AEP Trend 評分儀表板測試在 rebase 前曾兩次逾時（與本次改動無關的區塊），之後單跑與整套皆通過。
- [ ] 擁有者在公司測試電腦的安裝版 GUI 走一次：BI 建置 → 在這台 OEP 使用 → 助理直接引用並看到「本機・未發布」；對話建置 Sales OI 草稿 → 不預覽、不重新上傳 mapping 直接執行。

### 1.0.38 現場回報：計畫先等擁有者、步驟對齊、範本中文化、知識庫優先、只用 Gateway 提供的模型（2026-12-02，分支 `t3/fix-plan-knowledge-localization`）

[決策紀錄](DECISIONS.md#2026-12-02-field-report-on-1038-plans-wait-for-the-owner-plan-steps-match-the-run-template-text-follows-the-conversation-knowledge-before-the-web-served-models-only)

- [x] 計畫產生的那一輪，OEP 依擁有者自己的訊息判斷：沒有「直接建／不用確認／build directly」等字句，`oep_build_assemble`（及同一草稿的範本、修改、試跑、寫入）回「等待擁有者」，卡片保留「照這個計畫建置」；模型自己送的 `build_directly` 不算。字句清單在 `build-phrases.json`，資料夾內同名檔可覆寫。
- [x] 計畫卡片依 Workflow 實際步驟（與執行紀錄相同編號）分組列出計畫細項，並說明對應方式。
- [x] Sales OI 範本的標題、說明、參數名稱、確認問題與選項依對話語言（zh-TW／en）寫入；步驟與活頁簿設定不變。
- [x] 「變更」（管理存取）或助理設定改動後，「可以選用的助理」提示立即更新。
- [x] 有授權知識庫的助理每輪先收到「Knowledge first」指示與知識庫清單，領域問題先查知識庫並引用，查不到、需要即時資訊或擁有者要求時才上網。
- [x] 讀到 Gateway 的 `/v1/models` 後只用它提供的模型（選單、健康檢查、預設、本次執行），內建清單只在讀不到時暫用；Gateway 可連線後 15 秒內自動讀取，回「invalid model」時重新讀取而非重試。
- [x] 測試：builder 合約 +2、default-skills +1、web-tools +1、gateway-models +2（並更新舊的內建清單預期）、`builder-plan` e2e 新增「一般請求只出計畫」對話、`build-plan-browser` 驗證分組與按鈕、`knowledge-local` 驗證提示更新、`capabilities` 驗證知識庫優先指示、新 `gateway-catalog-refresh` e2e（列入 `test:e2e:llm-gateway`）。
- [x] 關卡：lint 886 個檔案、typecheck 通過、`npm test` 556/556、機密掃描零命中、`test:e2e:builder` 15/15、`test:e2e:knowledge` 5/5、`test:e2e:sales-orders` 20/20、`test:e2e:capabilities` 22/22（第一次跑時與其他工作同時執行，Skill 載入回合失敗 1 項、第二次 4 項為 503／逾時，單獨重跑全數通過）、`test:e2e:llm-gateway` 4/4、`build-plan-browser` 1/1。首次 `npm test` 在提交掛鉤同時執行時 547/556，逾時的檔案單獨重跑後只剩 1 項真實失敗（Gateway 交接後待選模型被自動選定），已修正並納入 556/556。
- [ ] 公司測試電腦實測：一般請求 → 計畫卡片（有按鈕、3 個中文步驟）→「照這個計畫建置」→ 試跑通過 → 擁有者執行與 A5 報表一致；知識庫問題不先上網。同事電腦：不再送 claude-haiku，設定頁列出 Gateway 的三個模型。
### 對話回合速度：計時、連線、提示大小與工具迴圈（2026-12-02，分支 `t3/instrument-optimize-turn-pipeline`）

- [x] 每個回合記錄各階段時間、每次模型呼叫的首字時間與提示大小（依部分估算）、每次工具的名稱、時間與結果（不含內容）；對話「進階」顯示一行摘要。 [決策紀錄](DECISIONS.md#2026-12-02-chat-turn-latency-timings-transport-prompt-size-and-tool-loops)
- [x] OpenCode 連線檢查後重複使用（讀取）或預先檢查一條備用（送出），不再每個請求跑兩次 netstat；回合準備改為並行，權限未變時不再更新。假模型 0 秒時一般回合 OEP 額外時間 1.59 秒 → 0.32 秒。
- [x] 建置器、Python、Office、安裝工具群組只在需要時提供；Skill 清單精簡。「OK」首次提示約 11.2k → 5.1k tokens。
- [x] 工具使用指引（閒聊直接回答、可並行查詢、先查已授權知識庫）與同回合相同查詢沿用第一次結果；不設任何上限。
- [ ] 在公司測試電腦安裝版以真實模型重量：一般回合與工具回合的「進階」計時、首字時間、提示 tokens，並確認建置器（A4）流程在工具群組按需提供下仍順利。
- [ ] 擁有者決定：是否改變「整段回覆含憑證標記就整段遮蔽」的規則，以便逐字串流回覆（目前每次模型呼叫結束即顯示）。

### 知識庫儀表板外掛宿主（2026-12-02）

- [x] 外掛可接收已啟用版本事件，依權限分頁讀取使用中的知識庫卡片，並以指定版本的卡片作為送審證據。 [決策紀錄](DECISIONS.md#2026-12-02-expose-active-knowledge-editions-to-plugins)
- [x] 工作程序可依名稱取得憑證，並透過宿主向宣告的 HTTPS 主機發出請求。外掛頁可讓擁有者編輯自己的 `settings.json`。
- [x] Windows 隔離驗證通過。lint 檢查 876 個檔案、typecheck 通過、`npm test` 542/542、`test:plugins` 25/25、SDK 合約 32/32、知識庫端對端 5/5，機密掃描 1,728 個檔案零命中。
- [ ] 將宿主合約 1.1.0 移植到 OEP-plugin SDK 0.2.0，並讓儀表板改用宿主的 HTTPS、版本證據及設定介面。

### 桌面版（Electron，2026-11-28；已整合進 1.0.15 main，分支 `t3/integrate-electron-desktop`，1.0.16）

設計見 [決策紀錄](DECISIONS.md#2026-11-28-desktop-application-design-electron-thin-shell-1016-track)，操作見 [OPERATIONS](OPERATIONS.md#desktop-application-electron)。

- [x] Electron 薄外殼：服務以 `OEP.exe` 的內建 Node 另開程序執行，私有 IPC 交付配對網址；單一實例、系統匣「開啟 OEP／停止服務並結束」、關窗提醒、導覽與外連限制、權限只給 OEP 的麥克風。
- [x] 發行：`npm run build:desktop` 產出 setup.exe（NSIS LZMA）與 ZIP，不帶 `vendor/node`，`node_modules` 改為 tree-shaken bundle，安裝程式內容逐檔比對發行清單。
- [x] 桌面版安裝程式即時顯示繁中或英文步驟，驗證及複製時顯示檔案數和百分比。靜默安裝將進度寫入既有紀錄檔。[決策紀錄](DECISIONS.md#2026-11-30-stream-desktop-installer-progress)
- [x] 維護腳本認得 `OEP.exe`：安裝、升級（含瀏覽器版 → 桌面版）、回退、解除安裝、捷徑、登入排程、Windows「應用程式」項目。
- [x] 自動測試：`npm run test:desktop`、`npm run test:e2e:desktop`（打包後的 App、合成 Gateway、外掛安裝、維護停止、無遺留程序）。
- [x] 打包版測試使用記憶體內的專案憑證，驗證 PowerShell 提示字元、專案路徑及終止程序。發行關卡在缺少 ZIP 或 PowerShell 7 時直接失敗，升級測試支援 standard 與 bundled 瀏覽器 ZIP。 [決策紀錄](DECISIONS.md#2026-11-30-require-the-packaged-desktop-release-gate)
- [x] 修正 Windows PowerShell 執行原則為 Restricted 時桌面版無法啟動。加入啟動階段代碼、雙語原則提示、Doctor 上次失敗階段，並將 OpenCode 首次版本檢查延長至 30 秒。 [決策紀錄](DECISIONS.md#2026-11-30-fix-windows-powershell-desktop-startup)
- [x] 桌面版安裝程式依交接契約偵測或安裝本機 Gateway，設定 Windows 認證與預設模型，並在首次設定和 Doctor 顯示交接狀態。含合成 Gateway 與 Windows 套件測試。 [安裝指南](guides/OEP_Colleague_Guide.md#使用本機-gateway-套件)
- [x] 將 Gateway 三種選項移到 NSIS 安裝精靈。發行目錄移動遇到檔案鎖時重試，必要時複製並驗證新的暫存目錄。升級時顯示 OEP 已關閉，回退完成後重新開啟前一版。 [決策紀錄](DECISIONS.md#2026-12-02-make-the-gateway-choice-a-native-setup-page)
- [x] 修正 1.0.38 安裝精靈在 Gateway 選項前無回應。以背景程序執行可取消的 Gateway 檢查，選定 Gateway 後才核對並解開安裝套件，且在紀錄檔留下各階段耗時。 [決策紀錄](DECISIONS.md#2026-12-02-keep-setup-responsive-before-the-gateway-choice)
- [x] 修正 1.0.38 現場回報。每次安裝保留完整的預檢與安裝紀錄。選擇僅限本機時，安裝程式要求一次 Windows 核准以移除既有的區域網路防火牆規則。內建 Gateway 啟動或測試連線時會更新衍生設定，設定頁與對話顯示診斷和對應的復原動作。 [決策紀錄](DECISIONS.md#2026-12-02-recover-the-built-in-gateway-after-setup)
- [x] 內建 Gateway 的背景啟動與登入自動啟動共用 UTF-8 輸出及紀錄檔。啟動程序提早退出時，命令會回傳錯誤、紀錄檔位置與診斷摘要。
- [x] 有可用設定時，安裝程式完成 Windows 登入、背景啟動與模型清單驗證後才套用內建 Gateway。可重跑同版安裝來修復無效設定，完成頁顯示連接埠與模型數或失敗步驟。
- [x] 整合進 1.0.15 main（含 SearXNG、專用 Edge、預設 Skill、browser-operate）；排程表單 RAG 版本與知識庫標題修正；「尚未連線」根因（升級測試資料的 MCP 缺 `name`）已修。見 [決策紀錄](DECISIONS.md#2026-11-28-desktop-app-integrated-into-1015-main-1016)。
- [x] 桌面版與瀏覽器版使用 Gateway 語音聽寫，輸入設定可測試與選擇模型；瀏覽器版保留內建聽寫。 [決策紀錄](DECISIONS.md#2026-11-28-gateway-dictation-in-desktop-and-browser-mode)
- [x] 統一對話輸入區的檔案與資料夾選取，依格式、大小與保密規則上傳或引用本機。在輸入框上方顯示可預覽與移除的附件。 [決策紀錄](DECISIONS.md#2026-11-29對話輸入區統一附件操作)
- [x] 在「附加」提供唯讀 Git 儲存庫參照，並可從「專案與資料夾」移除資料夾參照或刪除 Git 快取。 [決策紀錄](DECISIONS.md#2026-11-29-project-root-folder-and-git-references-through-attach)
- [x] 1.0.22 回報：所有安裝預設顯示外部幫手，升級保留已儲存的關閉選項。 [決策紀錄](DECISIONS.md#2026-11-30-enable-external-helpers-by-default)
- [x] Windows 外部幫手支援 PowerShell 啟動器、Cursor 的 `agent` 命令及 Gemini 的 nvm、Volta、pnpm 安裝位置。Cursor Agent 和 Gemini CLI 可從設定及 Doctor 安裝。安裝完成會重新檢查版本並提供登入，含繁中及英文 Chromium 測試。 [決策紀錄](DECISIONS.md#2026-12-01-install-missing-external-helpers-from-settings-and-doctor)
- [x] 1.0.22 回報：修復 Windows 貼圖預覽與送出，顯示圖片縮圖，並同步附件移除、計數與送出內容。Chromium 驗證繁中、英文、390 px 與 1440 px。 [決策紀錄](DECISIONS.md#2026-11-30-keep-pasted-images-available-in-chat)
- [x] 移除 `dxcompiler.dll`（只有 WebGPU 用，OEP 未使用；量測與 e2e 通過）。
- [x] `npm run build:desktop -- 1.0.16`（未簽署）。
- [x] 修正 setup.exe 從瀏覽器版 1.0.15 升級時在比對步驟必定失敗並回退：資料工具改在自己的發行根目錄執行（原本依工作目錄找 SQL 定義檔，setup.exe 的工作目錄是暫存資料夾）；比對失敗訊息附上原因；升級與維護停止時結束這套安裝留下的舊版啟動程式與專用 Edge。已重建 1.0.16。見 [決策紀錄](DECISIONS.md#2026-11-28-upgrade-data-tools-run-from-their-own-release-root-setupexe-upgrade-failure)。
- [ ] 技術負責人：以重建後的 setup.exe 在擁有者電腦重試升級（步驟見 [交接](HANDOFF.md)），通過後合併 `t3/d2fecd32`。
- [ ] 技術負責人：跑 install、upgrade、backup、windows、excel、`test:release:bundled` 關卡；審查整合分支後合併。
- [ ] 擁有者或 IT：申請 Authenticode 憑證並設定 `OEP_SIGN_COMMAND`；未簽署前同事會看到 SmartScreen 提示。
- [ ] 乾淨 Windows 11 實機：原生選檔視窗、實體麥克風收音、系統匣操作、登入自動啟動、1.0.15 瀏覽器版實機升級（見 [發行檢核](RELEASE_CHECKLIST.md)）。
- [ ] 後續：Windows 通知、自動更新。

### 1.0.17 擁有者回報的工作台修正

- [x] 移動停止服務、統一選項排列、預設 Coding 智能體、專案檔案語法與預覽、可收合的側邊欄。 [決策紀錄](DECISIONS.md#2026-11-29擁有者回報的-1017-工作台修正)

### 對話中的指令區塊

- [x] 助理回覆的指令區塊提供換行與複製。由擁有者點擊後，符合條件的指令會送到本機專案終端機。含不可見字元、超過 8 KiB 或無法完整貼上的指令可複製後檢查。 [決策紀錄](DECISIONS.md#2026-11-29-paste-runnable-command-blocks-through-the-owner-terminal)

### 1.0.21 B1-C

- [x] 在已配對的主助理與專案助理對話提供隔離指令。支援 Python 與唯讀 Git，保留專案檔案的變更審核及輸出下載。
- [x] 高風險指令由擁有者在對話輸入一次性確認碼。提供繁體中文與英文提示，並更新內建開發 Skill。
- [x] 加入指令允許清單、確認碼、隔離資源限制與 Chromium 雙語流程測試。 [決策紀錄](DECISIONS.md#2026-11-30-implement-b1-c-isolated-agent-terminal)

### OEP 1.0.17 整合

- [x] 合併外部幫手隔離修正與 Gemini CLI、新訊息、統一附件、專案根目錄與右上角版本。遷移 032–034 使新資料庫及 v31 資料庫到達 Web v34。 [整合交接](HANDOFF.md#2026-11-29-oep-1017-整合)
- [x] 建置 1.0.17 桌面 setup.exe，以 1.0.15 bundled ZIP 驗證升級、回退、Web v34 與背景程序清理，並確認端對端測試視窗在畫面外。

### 核心功能計畫（共識）

依據 [審查共識](reviews/CORE_PLAN_CONSENSUS.md)（2026-11-26）。每項的範圍、檔案、遷移編號、測試、驗收與回退以該文件第 2 節為準。整合版已使用 `024` 及 `025`，後續遷移從 `026` 起。

Wave A：不需擁有者決定（依序；C1、C2 可並行）

- [ ] C1 凍結 1.0.10 基準：記錄整合 SHA、schema 與基準結果，補「OpenCode 重啟後重開會話」、重啟標記與 `projectSkills` 測試。
- [ ] C2 修正新增 Telegram bot 無法重送（`resend` 改用完整 `accountId`），補測試。
- [ ] C3 Workflow Run 來源紀錄（migration `027_workflow_run_sources.sql`，聊天、能力頁、Telegram 三個入口同交易寫入）。
- [ ] C4 首頁 workflow 候選選擇、修正清單截斷、缺輸入不建 Run，以合成 RF log → XLSX 驗收。
- [ ] C5 聊天卡片接手的 run 標記 `entry='web-chat'` 與來源會話，接手時重新檢查授權。
- [ ] C6 Telegram `/run` 建 Run 與存 Run ID 之間崩潰的對帳（`request_key`）。
- [ ] C7 Skill 回復上一版與新 Skill 草稿表（migration `028_skill_drafts.sql`），記錄使用的 Skill digest。（只提案部分由 B0 建造工具取代，見「內建智能體自建能力」）
- [x] C8 Main Agent「只提案」工具：由 B0 `oep_build_*` 與共用提案層取代，核准僅限擁有者 UI。

Wave B：依擁有者決定（共識文件第 3 節 D1–D5）

- [x] C9 Project 入口：已實作專職助理＋資料夾、測試指令與預設分支、`main` 移交與 ACL 對帳、衝突後重新產生提案與唯讀委派。1.0.13 整合採用 `026_project_settings.sql`。外部 CLI 實機驗收（T8）待擁有者帳號設定完成。 [決策與回退](DECISIONS.md#2026-11-27-c9-project-entry)
- [x] C9 工作台專案側欄與唯讀檔案瀏覽器。新增及解除綁定沿用助理權限，檔案樹支援鍵盤操作、提案標記與窄版面板。 [決策](DECISIONS.md#2026-11-27-c9-projects-sidebar-and-file-explorer)
- [x] C9 專案根目錄：在「專案與資料夾」選擇本機根目錄。新增專案時預覽最終路徑，可建立空資料夾或複製 Git 儲存庫，沿用專職智能體的寫入綁定與變更審核。Web 遷移 `034_projects_root.sql`。 [決策](DECISIONS.md#2026-11-29-project-root-folder-and-git-references-through-attach-owner-decision)
- [ ] C10 Sales 的 Telegram 情境：沿用現有 BI 收件 bot（D3）。
- [ ] C11 同一助理可同時處理多個對話（D5）：寫入型會話各自使用獨立工作副本（git worktree 或複本），合併回專案前經審查；排在 C9 之後。
- [x] 擁有者回覆 D1–D5（2026-11-26）：D1 專職助理＋資料夾；D2 主助理不再新綁、已綁移交；D3 現有 BI 收件 bot；D4 核准的新版 Skill 立即套用到已開對話；D5 **不接受排隊，同一助理要能同時做**（新增 C11）。

### 外部幫手原生能力（2026-11-26）

- [x] 依選項 A 啟用 Claude Code 與 Codex 原生子代理，分供應商設定執行時限，Claude Code 另可設定回合上限。新增合成子程序測試，涵蓋取消、時限、原始資料拒讀及檔案驗證。分支 `t3/external-helper-native-capabilities`。 [擁有者決策](DECISIONS.md#2026-11-26-外部幫手原生能力擁有者選項-a)
- [ ] 如需擴大 shell 範圍，先實作並驗證 Windows 子程序的網路限制。確認 Cursor 的供應商原生網頁搜尋是否有可驗證的停用控制。整合時確認與 C3 的 Web 遷移順序。

### 新訊息提示（2026-11-29，分支 `t3/owner-attention-badges`）

- [x] `GET /api/attention` 統一計算需要擁有者處理的項目：審核頁草稿、名片變更、等待核准的 Workflow 草稿、排程工作核准、Workflow 檢查點、瀏覽器送出確認碼，以及外掛信箱中待處理、重要或失敗的事件。Web 遷移 `033_attention_seen.sql` 記錄「已看過」時間，開啟頁面即清除數字。 [決策](DECISIONS.md#2026-11-29-owner-attention-badges-and-notifications)
- [x] 工作台右上角身分區塊加入「新訊息」按鈕與最新項目清單；左側「審核」「能力」「外掛」與各外掛項目、外掛信箱標題顯示數字，重要項目使用較醒目樣式；每 20 秒更新，以 aria-live 播報。設定 → 外觀 → 通知可關閉數字與桌面通知。
- [x] 桌面版在工作列圖示與系統匣提示顯示數字，重要外掛事件、失敗與等待核准時跳出只有標題的 Windows 通知，點擊後開啟該項目；鎖定畫面與視窗在前景時不顯示。
- [x] 1.0.17 整合分支通過打包後的桌面端對端情境。 [整合交接](HANDOFF.md#2026-11-29-oep-1017-整合)
- [ ] 在安裝版 GUI 實際點擊 Windows 通知。
- [ ] 外掛事件失敗的時間點以 OEP 首次察覺為準（每 20 秒檢查一次）；若日後需要精確失敗時間，再為 `plugin_events` 加欄位。

### 同事預覽版（P0；不設硬期限，品質優先，見 DECISIONS 2026-11-24）

- [ ] 以 main 重建 1.0.1 colleague-preview（擁有者 2026-11-24 決定），更新發行說明與指南（Gateway 可用 http），外掛預覽過期提示改善。分支 `release/1.0.1-preview`。
- [ ] 修正 BI 知識庫外掛「來源」區：路徑欄位直接開資料夾選擇、修復「匯入工作草稿」沒反應、來源只留「建立知識庫」與「匯入維護／草稿資料庫」。分支 `fix/bi-plugin-source-ux`。
- [ ] 技術負責人跑完整常設關卡與 bundled 安裝測試，升級擁有者安裝版並請擁有者驗證。
- [ ] 擁有者以乾淨電腦、一般使用者權限、真 Gateway 與 Telegram 驗收後核准交付（週三）。
- [ ] 發行說明註明：自備 Python 的安裝需補裝 `pypdfium2`（bundled 已內含）。

### 只有擁有者能做（P1）

- [ ] 在 Share Platform 管理頁建立 OEP 測試帳號邀請（帳號目前未設密碼，可由 AEP 一鍵登入後設定）。
- [ ] 請 chatrs 管理員為 gpt-5.x 開啟 Vision。
- [x] 回答「日常資料夾／獨立資料夾」用途問題（2026-11-24：移除拆分，見 DECISIONS）。
- [ ] 外部 coding 幫手：建立專用帳號、安裝官方 CLI、訂閱登入驗收（L274、L318）。
- [ ] 其他擁有者驗收：Edge 麥克風（L293）、Gmail MCP（L308）、本機附件參照（L331）、真實掃描文件 OCR（L380）、授權與來源審查（L182）。
- [ ] 決定推送 GitHub 的時機（推送後確認第一次 Windows CI）。

### 公司測試電腦（P1，週四後第一優先）

- [ ] 公司 Workflow：SDE 週報（原版讀 GitHub Projects、v2 讀 Issues）、release-package（五個獨立階段）、sales-to-chipset（依擁有者的活頁簿與規則彙整晶片組需求）。已移植至以 1.0.11 為基礎的分支，沿用 Web schema 23。待技術負責人在指定測試電腦依 [實機驗收步驟](design/COMPANY_WORKFLOWS_LIVE_TEST.md) 先預覽、再核准，確認 Sales OI 預期的輸出後合併。
- [ ] Sales OI 樞紐分析（AEP `sap-sales-orders-report@1.0.9`）：OEP 版 `engineering/sap-sales-orders-report@1.0.0` 與瀏覽器操作能力 `oep/browser-operate@1.0.0` 已在分支 `t3/sales-oi-browser-workflow` 完成，合成測試通過，未新增 Web 遷移。待技術負責人在指定測試電腦依 [銷售訂單報表步驟](design/COMPANY_WORKFLOWS_LIVE_TEST.md#sales-orders-report) 填寫本機設定、先試跑、再與 AEP 最後一次通過的結果逐格比對。 [決策](DECISIONS.md#2026-11-27-browser-operation-and-the-sales-orders-report-port-1015-track-6)

### 1.0.22 SOP 產生 Sales OI

- [x] 新增 Word SOP 文字與圖片替代文字擷取。建構試跑可綁定同一對話的合成 XLSX。
- [x] 建構草稿沿用受審核的 CRM 瀏覽器操作和既有 Sales OI 報表產生器。預覽以合成列試算，實際查詢和輸出受擁有者確認關卡管制。
- [ ] 在公司測試電腦以真實的 SOP、對照檔、CRM SSO 和輸出資料夾授權完成實機驗收，與手寫工作流程逐格比較。 [實機驗收](design/COMPANY_WORKFLOWS_LIVE_TEST.md#1022-由-sop-產生-sales-oi-工作流程的實機驗收)
- [ ] 公司 MXO AI MCP 與真實儀器驗收（L396）。
- [ ] Share Platform 實機安裝與送審（需測試帳號）。

### 進行中與待合併（2026-11-24，依序）

- [x] 對話訊息操作改為四個圖示，讚、倒讚和會話筆記可切換，回覆直接聚焦輸入框。會話筆記從工作台選單開啟，保留既有筆記文字及匯出。 [決策](DECISIONS.md#2026-11-26-對話訊息操作與會話筆記)
- [x] 找出瀏覽器測試「Excel 卡片／交辦 422」不穩定的根本原因（分支 `fix/browser-relay-422-flake`）。修好後才合併下列 UI 分支。 已合併 main `8822bc8`。
- [x] BI 知識庫頁照 AEP 改版，外掛 1.2.3、滿版（分支 `ux/bi-knowledge-aep-parity`，已完成待合併）。 已合併 main `8822bc8`。
- [x] 中間／右側可拖拉分隔線（分支 `ux/resizable-side-panel`，已完成待合併）。 已合併 main `8822bc8`。
- [x] 能力頁照 AEP 改版（分支 `ux/capabilities-aep-parity`，進行中）。 已合併 main `8822bc8`。
- [x] 外部幫手加入 Cursor Agent（分支 `phase-3i/cursor-agent`，進行中）。 已合併 main `8822bc8`。
- [x] 以上合併後重建同事版（1.0.2）、完整檢查通過、擁有者已升級至 1.0.2。
- [ ] 擁有者驗收 1.0.2（BI 知識庫頁、能力頁、分隔線、Cursor Agent 設定）；調查「助理新增後無法調整設定」回饋。

### 下一批（2026-11-25 擁有者要求，依序）

- [x] 能力與市集改用共用頁籤，涵蓋 390 px 橫向捲動、寬窄版鍵盤操作及中英文市集。 [決策紀錄](DECISIONS.md#2026-11-26-能力頁與市集頁籤)
- [x] 能力 → MCP 支援匯入單一遠端 MCP 設定，保留原名、提供雙語右側表單與 JSON、分開一般標頭與 Windows 認證管理員機密，顯示具體連線結果。遠端工具最長可等 600 秒。 [繁中表單](validation/gui/mcp-remote-form-zh-TW.png) · [繁中 JSON](validation/gui/mcp-remote-json-zh-TW.png) · [英文表單](validation/gui/mcp-remote-form-en.png) · [英文 JSON](validation/gui/mcp-remote-json-en.png)
- [x] BI 頂部知識領域整頁切換、AI 協助聊天置頂、右側面板分頁（1.0.8，main `7101a31`）。
- [x] 轉檔 Markdown 可編輯，保留原始轉檔與版本稽核，支援差異、還原及重新擷取。 [繁中](validation/bi-ux/zh-TW-conversion-markdown.png) · [英文](validation/bi-ux/en-conversion-markdown.png)
- [x] 候選與審核卡片在右側以 Markdown 編輯及預覽，支援表單模式、逐行驗證、插入引文與捨棄。 [繁中](validation/bi-ux/zh-TW-review-markdown.png) · [英文](validation/bi-ux/en-review-markdown.png)
- [x] Marketplace 連線只填主機、錯誤保留輸入（1.0.9）。
- [x] 修正 1.0.9 回報的 Marketplace 登入無回饋問題。帳號密碼和個人 Agent 登入碼均顯示雙語進度、結果與重試資訊，並在合成 HTTPS 市集驗證忙碌、成功及失敗時的欄位保留行為（1.0.10）。 [繁中成功](validation/share-sign-in/success-zh-TW.png) · [英文成功](validation/share-sign-in/success-en.png) · [繁中錯誤](validation/share-sign-in/error-zh-TW.png) · [英文錯誤](validation/share-sign-in/error-en.png)
- [x] 以 17 段合成繁中 HTML 重現模型外加引號造成的 BI 擷取失敗。修正模型輸出處理，保留段落、原文偏移與捏造引文的拒絕測試。
- [x] BI 轉檔與 Markdown 預覽支援 HTML 內嵌圖、靜態 SVG、合併儲存格及可讀取的圖表資料。沿用核准的媒體來源與 OCR 權限，保留既有轉檔引用。 [轉檔決策](DECISIONS.md#2026-11-26-bi-html-圖片表格與圖表資料)
- [x] MCP 遠端設定：表單／JSON 分頁、匯入常見格式、一般與機密標頭分開、逾時上限 600 秒（1.0.9）。
- [x] BI 試用回饋：修正 Trend 欄位驗證、保留網頁圖片及圖表上的文字、顯示和編輯領域預設擷取指示、批次處理候選卡片，並在基準測試階段檢視全題組與 Dashboard。分支 `fix/bi-owner-feedback-1126`，主程式及 BI Knowledge 1.6.1。 [決策](DECISIONS.md#2026-11-26-bi-擁有者試用回饋) · [合成資料雙語驗收畫面](validation/bi-owner-feedback)
- [x] BI 卡片與基準測試：候選卡片與原文分頁、擷取欄位檢查、批次選擇與套用、側欄題組清單、逐題人工評分及 Dashboard 趨勢。加入合成資料瀏覽器測試，檢查步驟、頁面及右側設定分頁切換。 [決策](DECISIONS.md#2026-11-26-bi-卡片檢視與基準測試評分)
- [x] Telegram BI 收件在外掛未安裝或停用時保留原始資料並回覆收件結果。安裝後可在 BI 頁面繼續處理，排程暫停顯示在 Telegram 和「排程與工作」。已加入合成收件、續行與來源歸屬端對端測試。
- [x] 擁有者貼到 BI bot 的公開 HTTPS 網址依原始訊息授權，經 BI 轉檔保留 HTML 與圖片。Telegram 和工作台顯示連結失敗原因與補件方式。 [收件決策](DECISIONS.md#2026-11-27-telegram-bi-owner-selected-article-intake)
- [x] Telegram 助理顯示輸入指示及單則雙語進度，更新原訊息並在重啟後沿用已確認的訊息 ID。 [進度決策](DECISIONS.md#2026-11-27-telegram-typing-and-progress)
- [ ] 持續觀察 `test:telegram`「paired channel settings … third bot」的 Probe deadline expired。2026-11-27 合成環境在改綁及外部來源回覆的等待階段重現逾時，後續完整重跑通過 9 項。失敗時保留收寄件與派送狀態供對帳，探測時限維持原值。
- [x] 右側補充資料區預覽 PDF 與 HTML，提供外部網址閱讀版及確認後開啟預設瀏覽器。 [雙語截圖](validation/document-previews)
- [x] BI 轉檔及引文分頁可切換原始網頁與轉檔文字，並在原始網頁標記可定位的引文。 [決策](DECISIONS.md#2026-11-26-bi-原始網頁預覽)
- [x] 修正核准的 HTTPS 新聞頁閱讀版空白，從來源卡片直接查看已儲存的原始網頁或重新轉檔。新增預設開啟的網頁雜訊過濾、移除數量摘要及引用回歸檢查。 [決策](DECISIONS.md#2026-11-26-bi-閱讀版與網頁雜訊)
- [x] BI 擷取入庫支援逐張及批次捨棄原因、收合的已捨棄清單、還原與執行摘要統計。 [決策](DECISIONS.md#2026-11-26-bi-候選卡片捨棄原因與還原)
- [x] BI 擷取 Skill 各自開啟 Markdown 預覽及編輯分頁，可儲存至當前領域、還原預設，並在接受 AI 提案時保留尚未儲存的編輯。 [決策](DECISIONS.md#2026-11-26-bi-擷取-skill-的-markdown-分頁)
- [x] BI 建置頁顯示審核、核准與發布的後續操作，並可直接發布已核准草稿。擷取 Skill 分頁新增 AI 對話、Markdown 差異與套用後手動儲存，機密範圍只提供 Gateway。 [決策](DECISIONS.md#2026-11-27-bi-審核發布與擷取-skill-助理)

### 後續（P2，依序）

- [x] 將頂部的 BI 知識領域套用到轉檔、擷取、基準測試、審核、Dashboard 和卡片。領域管理與證據規則沿用右側附加資料區，各設定面板顯示目前領域，並在手動編輯器上方提供可儲存紀錄的 AI 協助聊天。 [繁中畫面](validation/bi-ux/zh-TW-domain-top-bar.png) · [英文窄版畫面](validation/bi-ux/en-domain-top-bar.png) · [AI 協助](validation/bi-ux/zh-TW-ai-ingest.png)
- [x] 更新共用附加資料面板的分頁列及關閉按鈕，驗證多分頁溢出、鍵盤操作、雙語無障礙標籤與窄版返回。 [繁中畫面](validation/gui/attachment-tabs-zh-TW.png) · [英文畫面](validation/gui/attachment-tabs-en.png)
- [x] 查明 `test:e2e:bi-plugin` 等待「已匯入 2 個卡片結構」偶發逾時（2026-11-25 在 `integ/wave-106` 出現 1 次，之後連續 2 次通過）。 已於 `fix/hook-cache-and-flakes` 修正（1.0.7）。
- [x] 設定 → 模型可隨時檢視與修改 Gateway 位址與金鑰（金鑰遮罩、測試連線、儲存並套用），移除「由資訊部門管理」文字（分支 `feat/gateway-settings-editable`，進行中）。 已整合至 1.0.6（main `a51fe19`），擁有者已升級，待驗收。
- [x] 審核卡片逐張／全選套用或刪除、主功能「外掛」區（移除獨立知識庫項目）、能力頁 Marketplace 分頁（分支 `ux/review-plugins-marketplace`，進行中）。 已整合至 1.0.6（main `a51fe19`），擁有者已升級，待驗收。
- [x] 主助理與所有助理可修改設定、助理專案資料夾、移除日常／獨立資料夾並自動命名會話（分支 `feat/assistant-settings-workspace`，進行中）。 已整合至 1.0.6（main `a51fe19`），擁有者已升級，待驗收。
- [x] BI 擷取 Skill、基準測試題組、Dashboard 的「AI 協助」產生與修改（DECISIONS 2026-11-25）。 （分支 `feat/bi-ai-assist`，進行中） 已整合至 1.0.7（main `783c187`），擁有者已升級。
- [x] 已發布知識庫匯出成 `.oepkb` 檔（可在其他 OEP 匯入問答）與上傳到 Share Platform（依 AEP 市集發佈與審核流程；機密不可上傳）（DECISIONS 2026-11-25）。 （分支 `feat/kb-export-share`，進行中） 已整合至 1.0.7（main `783c187`），擁有者已升級。
- [x] BI 領域套件（分支 `feat/bi-domain-packs`，進行中）：類別與規則可選領域對應的擷取 Skill、schema 預設只顯示最新版、候選卡片可編輯／捨棄並過濾廣告、自動分類依領域定義並附理由、每個領域帶基準測試題組與 Dashboard（自匯出匯入或 AEP 預設）、「需處理」卡片可就地修正（逐欄顯示引文與來源位置、可開啟原文段落、可改選引文；欄位驗證規則依 AEP 區分事實欄位與敘述欄位，不放寬）。 已完成：外掛 1.5.0、OEP 1.0.5（main `42018de`），擁有者已升級，待驗收。
- [x] 修正 BI 來源指定領域無效、重新轉檔、送審時設定基準測試與 Dashboard（外掛 1.4.0，OEP 1.0.4，main `66411d8`）；擁有者已升級至 1.0.4，待驗收。
- [x] 市集連線設定支援單一主機、各端點網址覆寫、欄位錯誤保留輸入、連線結果與共用憑證一次核對。使用本機合成 HTTPS 驗證。 [繁中畫面](validation/share-connection/connection-zh-TW.png) · [英文畫面](validation/share-connection/connection-en.png)
- [x] 市集憑證改由確認對話框釘選，登入後自動連結本機與重新整理目錄。目錄使用可鍵盤操作的卡片及右側詳情分頁，保留篩選和安裝確認。 [擁有者決議](DECISIONS.md#2026-11-26-擁有者決議登入市集即連結本機)
- [ ] 分享平台分頁：用 oep-test 實測連線與安裝 Skill／Workflow／知識庫。外掛與 MCP 的用戶端已完成（見下方 1.0.14 市集外掛與 MCP），仍需市集端依合約新增路由。
- [x] 2026-11-30 經 Cloudflare 臨時公開通道（Portal 與 Bridge 各一條）以隔離的 OEP 1.0.20 和 `oep-test` 實測：連線檢查、登入、本機連結、目錄皆成功；Workflow `company-agent/sync-test@1.0.0` 安裝成功（進入草稿，因依賴 AEP 專屬能力無法在 OEP 核准）。OEP 不需改程式即可用公開網址（不要釘選公開憑證）。市集既有 Skill 皆為含 commands 的指令型，OEP 不支援；市集版本無外掛路由。操作手冊在擁有者電腦（repo 外）。
- [x] 修正「OEP 送審的 Skill 裝不回 OEP」（`selector_hint`），分支 `t3/marketplace-skill-roundtrip`，契約測試 `share-skill-roundtrip.test.ts`。 [決策](DECISIONS.md#2026-11-30-marketplace-skill-round-trip-accept-the-selector-hint)
- [ ] 擁有者核准測試 Skill `oep-test/oep-tunnel-test@1.0.0`（已送審、待審）後：先用 1.0.20 安裝確認失敗，再用此分支版本經公開通道安裝確認成功，並記錄結果。
- [x] 1.0.14 市集外掛與 MCP（track 2，分支 `t3/marketplace-plugin-mcp`）：OEP 可送審與安裝 `.oepplugin` 及 MCP 描述檔；外掛安裝沿用本機同意流程（雜湊綁定、權限、收件與事件宣告），MCP 安裝為關閉且未信任狀態、密鑰存 Windows 認證管理員；市集未宣告支援時隱藏並以白話說明。以合成 HTTPS 市集驗證（`tests/e2e/share-platform-items.test.ts`）。無 Web 遷移。 [合約](design/MARKETPLACE_PLUGIN_MCP_CONTRACT.md) · [決策](DECISIONS.md#2026-11-27-marketplace-plugins-and-mcp-servers-1014-track-2)
- [ ] AEP 市集端依[合約](design/MARKETPLACE_PLUGIN_MCP_CONTRACT.md)第 3 節新增：功能宣告、外掛／MCP 目錄項目、`assets/download`、`assets/submit` 接受 `mcp`、`assets/submit-package`（平台擁有者）。
- [ ] 技術負責人整合後以測試帳號依合約第 6 節清單實機測試外掛與 MCP 的送審與安裝。
- [x] 查明瀏覽器測試 `gateway-models-browser.ts:281`（切換模型後等待回合 verified）偶發逾時的原因（2026-11-24 在 `feat/bi-knowledge-domains` 出現 1 次，之後連續 2 次通過；與已修的 MCP broker 時序問題不同處）。 已於 `fix/hook-cache-and-flakes` 修正（1.0.7）。
- [x] BI 知識庫「知識領域」、網頁本文擷取、schema 範本預設（外掛 1.3.0，OEP 1.0.3，main `530aad6`），擁有者已升級至 1.0.3，待驗收。
- [ ] 知識庫建置與分析可依知識庫／領域選用外部幫手，預設 Gateway，機密只用 Gateway（DECISIONS 2026-11-24）。
- [ ] 助理知識庫工具新增 `oep_knowledge_search`、`oep_knowledge_read`（保留 `ask`，引用仍由 OEP 驗證），以真實問題比較前後完整度與拒答率（DECISIONS 2026-11-24）。
- [ ] 助理的專案資料夾（可寫入）：預設審核後套用、git 專案可選直接寫入＋還原點、單一寫入者、ACL 授予與收回、機密標記（DECISIONS 2026-11-24）。先出設計文件再實作。
- [ ] 移除日常／獨立資料夾拆分（舊會話併入、檔案不動），未命名會話依第一則訊息自動命名（DECISIONS 2026-11-24）。
- [x] 加速 secret-scan 的 reference-transaction hook：同一個 tree 已掃過就跳過（以 tree OID 與掃描器版本做快取）。目前每次建立分支都全樹掃描，負載高時約 35 秒，導致 T3 建立 worktree 逾時（2026-11-24）。 （分支 `fix/hook-cache-and-flakes`，進行中，含兩項偶發逾時與 Telegram 等待時間量測） 已整合至 1.0.7（main `783c187`），擁有者已升級。
- [ ] 主功能「外掛」區：已安裝外掛依分類分組（知識庫建置、Dashboard、對外通道…）；「知識庫」頁只列已發布知識庫並有「建置新知識庫」捷徑（見 DECISIONS 2026-11-24 修訂；同事版發布前完成）。
- [ ] R23 對話中的模型選擇視窗。
- [ ] Workflow 剩餘對等功能、外掛／MCP 能力目錄（L391、L393）；Skill 腳本隔離與 R20 產生 Skill（L394）；`.oepkb`（L365）。
- [ ] 外部 CLI 的知識庫存取（依 2026-11-24 決策：只擋機密）與檔案 MCP 工具（L319）。
- [ ] 預設 20 個 Skill 清單確認（需求 10.3）；3C 觸發、3D 記憶、3H 自我成長、3J WhatsApp。
- [ ] 資料保留與清理政策（L107、L116）；Phase 0／1 遺留的 UNVERIFIED 與小修正改列已知風險（L23、L26、L27、L43–L50）。

## 同事預覽版 1.0.0-preview

- [x] 提供 Windows PowerShell 5.1 的每使用者安裝、捷徑、解除安裝及含 Python 的 bundled ZIP。
- [x] 提供公司 Gateway 初次設定、模型選擇、預覽功能開關及繁中使用指南。
- [x] 審查者重跑 install、upgrade、backup、web 及 Excel。 （2026-11-24 復盤：結案，1.0.0 與 0c6b561 全部關卡已通過，見 [復盤](reviews/TASKS_RETROSPECTIVE_2026-11-24.md)）
- [ ] 擁有者用一般使用者權限完成乾淨電腦、真 Gateway 和 Telegram 驗證，核准後交付同事。 [發行清單](RELEASE_CHECKLIST.md)

日期 2026-11-21（Asia/Taipei）。Phase 0 已合併至本機 `main`（`1c45494`），由 owner 豁免結案，原 v2 與修訂後的 gate 均未通過。Owner 已授權 Phase 1。 [決策紀錄](DECISIONS.md) · [Phase 0 gate](reviews/PHASE0_GATE_REPORT.md)

## Stage 1–4　審查與開工核准

- [x] Stage 1　Claude Code 與 Codex 完成獨立審查。
- [x] Stage 2　Codex 完整審查 Claude 兩份報告並回查固定版原始碼。Claude 只交叉讀了 Codex §A、§G、§H，§B–§F 未讀。
- [x] Stage 3　完成審查對照、ADR、v2、AEP gap、任務、決策與交接。
- [x] Stage 4　owner 回覆「接受所有建議預設並開工」，確認 v2 與 D01–D09。 [核准紀錄](DECISIONS.md#2026-11-21stage-4-核准與-phase-0-開工)

## Stage 5　開發

### Phase 0　驗證假設

- [ ] S1　版本、client、OpenAPI hash 已驗，容器 API 五類與 Automation 通過。O-3a 另驗原生 Windows `/api/info` 與基本 session；完整原生契約不在 O-3a 內。 [S1](validation/p0-s1-version.md)
- [x] S2　舊真 Gateway 穩定性 PASS 降為 **UNVERIFIED**。新斷言於合成 relay 證實兩 alias 各 10 回合及完整 forced turn。真 Gateway 重測待可驗 TLS 的 HTTPS 入口，key scope、認證異常與真故障矩陣仍待結。 [S2](validation/p0-s2-gateway.md) （2026-11-24 復盤：結案，公司 Gateway 為內網 HTTP 並已接受，key 範圍與認證異常列為 Gateway 已知風險，見 [復盤](reviews/TASKS_RETROSPECTIVE_2026-11-24.md)）
- [x] S3　合成附件有界轉換、逐格 oracle、Windows junction／路徑與入口限制通過。模型側證據取同一組 S2 容器 probe。 [S3](validation/p0-s3-attachments.md)
- [ ] S4　隔離容器三次斷線收斂達標。原生 Windows 時序與 upstream overflow 待驗。 [S4](validation/p0-s4-sse.md)
- [ ] S5　隔離容器的 auth、loopback、proxy、Origin／Host／CSRF 已驗。O-3a 原生 Windows listener 核對通過，完整原生 proxy 集成另行驗收。 [S5](validation/p0-s5-security.md)
- [x] O-3a　Windows 11 x64 本機的 native OpenCode 基本測試與合成 Job probe 通過。 [S6](validation/p0-s6-windows.md)
- O-3b　**WAIVED by owner – not tested**。真實 OS 睡眠／喚醒與登出／再登入無測試；此項無 GPT dots、VM 或 Hyper-V 工作。D06 行為與 RPO/RTO 仍為 **UNVERIFIED** 設計假設。
- [x] S7　已列授權、provenance、MIT、secret scan 和 hook。合成測試證明裸私網 IPv4 可脫離環境值偵測。公開 CI 執行待允許推送的時機。 [S7](validation/p0-s7-licensing.md)
- [x] 固定 48 題知識合成集、Recall@5、延遲與七份 probe 報告。 [基線](validation/p0-knowledge-baseline.md)
- [x] 修正第 1 輪　I-1 完整 forced turn、I-2 私網 IPv4 掃描、I-3 Phase 1 出口驗收補充。 [修正證據](reviews/PHASE0_GATE_REPORT.md)
- [x] O-4　Owner 核定最小 D08 smoke oracle，PDF 對照與雜湊測試通過；核定範圍僅限管線接線。 [D08 核定](validation/d08-oracle.md)
- [x] 第 4 輪　I-A 至 I-E 與兩項 Minor 已更新，O-3a 重測通過。 [實測與故障注入](reviews/PHASE0_GATE_REPORT.md#fix-round-4)
- [x] 結案　Owner 豁免 Phase 0 gate，已本機合併。O-1／O-2 繼續追蹤，O-3b 已免測，O-4 維持核定。 [責任人清單](HANDOFF.md#phase-0-owner-checklist)

### Phase 1　Runtime 與 SOP→XLSX

#### Phase 1 前置補強

以下 Phase 0 證據維持 **UNVERIFIED**。勾選只表示 Phase 1 的產品測試已涵蓋該情境。

- [ ] S4　跨客戶端／路徑的重複送件計數。
- [x] S4　已收到連線和開始事件後由客戶端切斷，再重連對帳。上游 overflow 仍待驗。
- [x] S2　合成供應方核對工具成功／失敗回傳的內容、call ID 與形狀。真 Gateway 已驗成功寫檔與 PDF，完整錯誤契約仍待驗。
- [ ] S4／S2　teardown 跳過清理、`SyntaxError` 轉 502 後 exit 0、遺失原始原因。
- [ ] S6　Job supervisor 遇 worker `null` 退出碼的失敗處理。
- [ ] Minor　Git 文件區分兩把設定鎖。
- [ ] Minor　`windows-job.cs` 檢查 `CloseHandle` 回傳值。
- [ ] Minor　secret scan CLI 無模式時靜默 exit 0。

#### Phase 1 實作及驗收

- [x] 管理監督程序、OpenCode client/session mapping 與權限。原生 Windows 測試通過。
- [x] 兩個並行 session 隔離、SSE 重連對帳、relay 合成錯誤契約及 evidence stub 通過。
- [x] 真 Gateway 的兩個核准 alias 均通過啟動健康檢查，實際完成 OpenCode 工具呼叫及 PDF→XLSX。
- [ ] 真 Gateway 的獨立圖片附件與完整錯誤契約維持 **UNVERIFIED**。
- [ ] 在 Windows VM 驗證 OpenCode 及子程序只能透過受限 relay 連核准 Gateway，完成旁路負例。 [出口驗收](IMPLEMENTATION_PLAN_V2.md#phase-1-egress-acceptance) （2026-11-24 復盤：需擁有者確認改列已知風險，見 [復盤](reviews/TASKS_RETROSPECTIVE_2026-11-24.md)）
- [x] 完成 run／receipt／manifest。合成 SOP→XLSX 連續 5/5、13 格逐格相等，9 類故障注入假成功 0。
- [x] 真模型 SOP→XLSX 連續 5/5。GPT 補跑與 Haiku 各有同輪連續 5 筆。合計 23 筆普通跑次，19 筆成功全部各驗 13 格，4 筆逾時相關失敗均留存。 [真模型重測](reviews/PHASE1_GATE_REPORT.md#gateway-恢復後的真模型重測)
- [x] 真模式故障注入以 Haiku 完成，1 個控制組通過，7 個負例全部判失敗，假成功 0。 [故障證據](reviews/PHASE1_GATE_REPORT.md#真模式故障驗收--phase1-uw6xyz)
- [x] 提交 Phase 1 gate 報告及原始紀錄位置。 [Gate 報告](reviews/PHASE1_GATE_REPORT.md)
- [x] Owner 確認 Phase 1 已合併並推送（`e616e6a`），授權 Phase 2。原報告保留各驗收項的證據與限制。

### Phase 2　Web、launcher 與附件

Owner 已核准開始。從 `e616e6a` 開 `phase-2/web-gui`，完成或具體受阻即留下驗收報告並交接。 [決策紀錄](DECISIONS.md)

- [x] 交付單鍵 Windows 啟動、同源 Web chat、選檔與拖放、Excel 投影及驗證產物下載。
- [x] 本機 Windows 驗收兩次啟動共用一個 supervisor、正常／強制停、三次 SSE 斷線、同源與檔案界線。WSH 測試於瀏覽器交接處使用測試接收器。
- [x] 真 Gateway 共 15 筆，14 筆通過，完整保留 2 筆請求逾時重試及 1 筆模型 JSON 失敗。最終 GPT 的 Chromium 驗收 3/3 通過。
- [x] 提交 Phase 2 操作及驗收文件。 [操作](validation/p2-windows-web.md) · [Gate 報告](reviews/PHASE2_GATE_REPORT.md)
- [ ] 乾淨 Windows 11 x64 VM 與實際預設瀏覽器交接、Windows 檔案 symlink、其他未驗項目及 Claude Code 輕量複核。 [待辦](reviews/PHASE2_GATE_REPORT.md#偏差風險及-owner-待辦)

### Phase 2b　GUI 功能對照與版面

- [x] 唯讀 AEP 功能盤點、owner 意見與版面規格。 [矩陣](AEP_GUI_PARITY.md) · [版面](GUI_LAYOUT.md)
- [x] GUI 外殼第二版已提交。完成可收合功能欄、對話輸入框、按需附加區、繁中操作文字、Chromium 回歸與合成樣張。 [驗收報告](reviews/PHASE2B_SHELL_V2_REPORT.md)
- [x] GUI 外殼第二版完成全部驗收。這次 Web HTTP、安裝、升級遇到執行中服務的鎖定或保護，Excel 真模型驗收暫停。 [驗收結果](reviews/PHASE2B_SHELL_V2_REPORT.md#驗收結果) （2026-11-24 復盤：結案，後續完整回歸已通過，見 [復盤](reviews/TASKS_RETROSPECTIVE_2026-11-24.md)）
- [x] 設定整頁與十個分類已實作，含窄版分類選單、分類記憶、行內回饋、控制項對照與 40 張合成樣張。 [設定頁驗收](reviews/PHASE2B_SETTINGS_PAGE_REPORT.md)
- [x] 設定頁的完整回歸通過。Chromium 連續三次通過，真模型 Excel 五次連續通過，發行及維護驗收通過，敏感資料掃描 0 hits。 [驗收結果](reviews/PHASE2B_SETTINGS_PAGE_REPORT.md#驗收結果)
- [x] GUI 重做藍圖分步 3 已交付知識庫、排程與工作、獨立審核、共用附加資料分頁、控制項對照與 36 張合成樣張。 [驗收報告](reviews/PHASE2B_KNOWLEDGE_JOBS_REPORT.md)
- [x] 分步 3 的完整回歸已通過，包含 Chromium 三輪、真模型 Excel 五次連續驗證、發行、維護與 0 hits 掃描。擁有者逐頁驗收待完成。 [驗收結果](reviews/PHASE2B_KNOWLEDGE_JOBS_REPORT.md#驗收結果)
- [x] GUI 重做分步 4 已交付繁中用語、淺色與深色、窄版、鍵盤操作、定稿控制項對照及合成樣張。 [驗收報告](reviews/PHASE2B_GUI_POLISH_REPORT.md)
- [ ] 完成分步 4 的擁有者逐頁驗收，並補跑受執行中 OEP 保護限制的 Web HTTP、真模型 Excel、安裝、升級及備份還原。 [驗收輸出](reviews/PHASE2B_GUI_POLISH_REPORT.md#驗收輸出)
- [x] 通用工作台與設定分批交付。知識、審核、Telegram、排程功能隨 3a、3b、4 交付。 （2026-11-24 復盤：結案，由 Phase 3 分期取代，見 [復盤](reviews/TASKS_RETROSPECTIVE_2026-11-24.md)）
- [ ] Phase 5 打包前完成 2b gate，逐項留驗收或省略理由。 （2026-11-24 復盤：需擁有者確認是否豁免，見 [復盤](reviews/TASKS_RETROSPECTIVE_2026-11-24.md)）

### Phase 3a　唯讀 BI/Wiki

- [x] 合成快照乾跑／shadow 遷移、provenance、備份還原與 Web 唯讀概覽。
- [x] FTS5 繁中與料號查詢、明確 Ask 檢索優先、共用 verifier、原生聊天 MCP。
- [x] 固定 48 題，兩個真 Gateway alias 各三輪，保留所有嘗試與未驗項目。最終各為 24/24 可答、24/24 不可答拒答、24/24 引用可重現。 [驗收報告](reviews/PHASE3A_GATE_REPORT.md)
- [x] 在 `phase-3a/repo-reader` 交付 BI 儲存庫發布解析、唯讀匯入、世代回復、結構檢查及 Web 入口。合成鏡像與兩個真 Gateway alias 的 48 題驗收已完成。 [資料夾操作](validation/p3a-repo-reader.md) · [驗收報告](reviews/PHASE3A_REPO_READER_REPORT.md)
- [ ] Owner 在自己的同步資料夾執行去敏檢查及選擇性的本機匯入，比對實際結構與遷移差異。目標 Windows 11 x64 VM 仍待補測。 [Owner 驗證步驟](reviews/PHASE3A_REPO_READER_REPORT.md#owner-本機驗證) （2026-11-24 復盤：需擁有者確認舊 3a 讀取路徑是否還要驗，見 [復盤](reviews/TASKS_RETROSPECTIVE_2026-11-24.md)）

### Phase 3b　Ingest／review／publish

- [x] 合成 BI staging／schema/evidence、Wiki sandbox 與人工核准核心流程。
- [x] 永續 job/effect ledger、冪等發布、失敗恢復及 rollback。
- [ ] Phase 3b GUI parity 剩餘功能及 Technical Lead 獨立審查。 [Gate 報告](reviews/PHASE3B_GATE_REPORT.md) （2026-11-24 復盤：需技術負責人確認後結案，見 [復盤](reviews/TASKS_RETROSPECTIVE_2026-11-24.md)）

### Phase 3a 後續

- [x] 3a-R1　段落去重並保留多卡出處，降低 frontmatter 單行權重，加入數字、型號及中文詞法加權與雙語合成回歸。 [驗證](reviews/PHASE3A_RETRIEVAL_REPORT.md)
- [x] 3a-R2　Gateway 回傳不可重試的 4xx 時，Ask 回傳 `gateway-rejected`，Web 顯示繁中說明。 [驗證](reviews/PHASE3A_RETRIEVAL_REPORT.md)
- [ ] 3b-R6　模型提議擷取只驗證引述存在於原文，不驗證提議的欄位值是否由該引述支持。審核畫面應並排顯示欄位值與引述，並評估要求值出現在引述內或標示差異。上傳來源的保留與清理政策待定。 [Technical Lead 審查 2026-11-21]

### Phase 4　Telegram 和三種 BI 觸發

- [x] Main／BI bot 隔離、durable inbox/cursor、outbox、`/ask`。 （2026-11-24 復盤：結案，已由 L114 與 3B 切片 3 完成，見 [復盤](reviews/TASKS_RETROSPECTIVE_2026-11-24.md)）
- [x] 即時、定時、Run Now 共用 claim，處理時區、漏跑與來源阻塞；實作啟動／恢復對帳，以模擬時鐘跳躍與終止程序／重啟做單元及整合驗收。真實 OS 睡眠／登出行為仍為 **UNVERIFIED**。 （2026-11-24 復盤：結案，模擬排程已驗，真實睡眠為已知限制，見 [復盤](reviews/TASKS_RETROSPECTIVE_2026-11-24.md)）
- [ ] 合成 crash/replay 與兩真 bot smoke，提交 Phase 4 驗收和獨立 review。
- [x] 假 API 重投、48 筆收件、程序終止、24 筆 BI effect、通知重試與模擬排程恢復已驗。Chromium 與原生 OpenCode 驗證工作頁、Main Topic 隔離及 Ask。真 bot、完整 GUI parity 及獨立審查仍為 **UNVERIFIED**。 [驗收報告](reviews/PHASE4_GATE_REPORT.md)
- [x] 複核修正已通過合成驗證。收件重試與處理期限、獨立指令、25 秒長輪詢、目標 BI 提案及不確定通知的人工重送。
- [ ] 為 `bi_sources` 的原始檔及補件內容定義保留期限或容量上限，並驗證清理及對帳。

### Phase 5　發行及回歸

- [x] 建置可重現 Windows ZIP、逐檔雜湊清單及外部 ZIP checksum，在本機以解壓後的內容載入啟動器。 [發行驗證](validation/p5-release.md)
- [x] 交付安裝、解除安裝、備份、回復、升級與回退腳本及隔離的安裝版驗收。 （2026-11-24 復盤：結案，已由 Phase 5B／5C 交付，見 [復盤](reviews/TASKS_RETROSPECTIVE_2026-11-24.md)）
- [ ] Windows VM 安裝、全程 E2E、升級、rollback 與備份恢復。
- [ ] SBOM、NOTICE、checksums、secret scan 和操作文件，含真實 OS 睡眠／登出的排程已知限制。 [文件計畫](IMPLEMENTATION_PLAN_V2.md#phase-0-owner-amendment)
- [ ] 提交 Phase 5 驗收和獨立 review。

### Phase 3b review follow-up

- [x] 3b-R1　Incremental BI changes, bounded uploads, legacy API, and crash/replay/concurrency coverage.
- [x] 3b-R2　First-publication deactivation, retained history, reactivation, and rollback crash recovery.
- [x] 3b-R3　Traditional Chinese review forms and Chromium BI publish, cited Ask, and rollback.
- [x] 3b-R4　Read-only Ask and MCP connection with a write-denial check.
- [x] 3b-R5　Explicit model proposal, fabricated-quote rejection, and both approved aliases exercised with synthetic text. [Improvement report](reviews/PHASE3B_IMPROVEMENT_REPORT.md)


## Phase 2b Slice 1

- [x] 完成工作台、日常設定、對話操作和專案隔離。部分實作與未驗項目見[驗收報告](reviews/PHASE2B_SLICE1_REPORT.md)。 （2026-11-24 復盤：結案，GUI 已改以 AEP 版型重做，見 [復盤](reviews/TASKS_RETROSPECTIVE_2026-11-24.md)）


## Phase 2b Slice 1b 進度

- [x] 專案側欄、會話清單與跨專案路由隔離。
- [x] 對話區、右側面板、設定及對話操作。詳見 [驗收記錄](reviews/PHASE2B_SLICE1B_REPORT.md)。 （2026-11-24 復盤：結案，GUI 已改以 AEP 版型重做，見 [復盤](reviews/TASKS_RETROSPECTIVE_2026-11-24.md)）

## Phase 2b Slice 2A 進度

- [x] 緊湊側欄、鍵盤列選單、安全 Markdown、工具卡、單回合停止，以及取消工作簿的帳本驗收。
- [ ] 驗收逐 token 顯示、SSE 斷線遺漏活動補齊、執行中工具取消與完整對比稽核。 [Slice 2A 驗收](reviews/PHASE2B_SLICE2A_REPORT.md) （2026-11-24 復盤：逐 token 串流若仍需要改開新任務，見 [復盤](reviews/TASKS_RETROSPECTIVE_2026-11-24.md)）

## Phase 2b Slice 2B 進度

- [x] 右側分頁、窄版面板、附件操作與預覽、工作台帳與 BI 摘要、同名 XLSX 產物差異。
- [x] 生成中顯示等候秒數，保留跨框架機密遮蔽。
- [ ] 另行驗收逐 token 串流、PDF 首頁及文字產物差異整合。 [Slice 2B 驗收](reviews/PHASE2B_SLICE2B_REPORT.md) （2026-11-24 復盤：與 L148 重複，見 [復盤](reviews/TASKS_RETROSPECTIVE_2026-11-24.md)）

## Phase 2b Slice 2C 進度

- [x] 設定頁、助理、外觀、模型、回合限制、執行環境、整合說明。 [驗收報告](reviews/PHASE2B_SLICE2C_REPORT.md)
- [x] 輸入、專案與資料夾、關於，以及其餘設定矩陣項目。Telegram 語音留在原階段。 （2026-11-24 復盤：結案，GUI 已改以 AEP 版型重做，見 [復盤](reviews/TASKS_RETROSPECTIVE_2026-11-24.md)）

## Phase 2b Slice 2D

- 對話操作與剩餘設定的實作、測試及開放項目見 [Slice 2D 驗收](reviews/PHASE2B_SLICE2D_REPORT.md)。

## Phase 2b Slice 3A

- 知識頁概覽、問答、品質、建置與整合設定的驗收及開放項目見 [Slice 3A](reviews/PHASE2B_SLICE3A_REPORT.md)。

## Phase 5B

- [x] 以隔離目錄驗證發行 ZIP 安裝、解除安裝、SQLite 備份及回復。
- [ ] 乾淨 Windows VM 或 Sandbox 驗開始功能表、登入和備份排程、安裝版工作流程及一般使用者權限。RPO、RTO 維持 UNVERIFIED。 [驗收狀態](reviews/PHASE5_GATE_REPORT.md)

## Phase 5C

- [x] 交付升級、前向 SQLite 遷移、成套回退和中斷復原。
- [ ] 在一般使用者的乾淨 Windows VM 驗證升級、回退、開始功能表與排程。實際環境的 RPO、RTO 維持 **UNVERIFIED**。 [驗收狀態](reviews/PHASE5_GATE_REPORT.md)

## Phase 5D follow-up

- [ ] Technical Lead verifies the first Windows CI run and all release hashes.
- [ ] Owner completes license and provenance review and the clean Windows VM run, including credential rebinding and RPO/RTO evidence.
- [ ] Complete the [release checklist](RELEASE_CHECKLIST.md) before designating a release candidate.

## Phase 2b Slice 4A

- [x] 設定頁列出內建知識 MCP，連至現有 BI 查詢開關。
- [x] 完成通用 MCP、專案授權、資料範圍、憑證與備份驗收。 （2026-11-24 復盤：結案，已由 4B／4C、MCP OAuth、能力頁涵蓋，見 [復盤](reviews/TASKS_RETROSPECTIVE_2026-11-24.md)）
- [x] 完成能力清單、技能安裝與新會話有效工具驗收。 [驗收紀錄](reviews/PHASE2B_SLICE4A_REPORT.md) （2026-11-24 復盤：結案，已由能力頁完成，見 [復盤](reviews/TASKS_RETROSPECTIVE_2026-11-24.md)）

## Phase 2b Slice 4B

- [x] 自訂 stdio MCP 定義驗證、儲存與備份回復。

## Phase 2b Slice 4C

- [x] 自訂 MCP 設定 API、啟動套用、專案與可驗證工具名稱的權限、隔離連線測試及繁體中文設定頁。 [驗收紀錄](reviews/PHASE2B_SLICE4C_REPORT.md)
- [ ] 補齊遠端成功情境與各遠端失敗原因的 Chromium 驗收。 [驗收紀錄](reviews/PHASE2B_SLICE4C_REPORT.md)

## Phase 3 工作台介面語言切換

- [x] 完成繁中與英文語言檔、即時切換與本機保存、工作台後端訊息代碼，以及雙語介面與英文樣張。 [驗收記錄](reviews/PHASE3_I18N_REPORT.md)
- [x] 擁有者驗收 Web HTTP、Excel、安裝、升級和備份還原。 （2026-11-24 復盤：結案，併入常設發行關卡，見 [復盤](reviews/TASKS_RETROSPECTIVE_2026-11-24.md)）

## Phase 3A 閘道模型清單

- [x] 探索並保存閘道模型清單，提供繁中及英文的模型勾選、測試、預設與閒置重啟。會話可保留紀錄並在原模型移除後改用預設模型，知識庫品質檢查沿用已套用的模型選擇。 [驗收紀錄](reviews/PHASE3A_GATEWAY_MODELS_REPORT.md)
- [x] 模型設定顯示未儲存提示，離開前確認捨棄變更。「儲存並套用」在閒置時自動生效，對話只有預設模型時可直接前往模型設定。 [驗收紀錄](reviews/PHASE3A_MODEL_SETTINGS_UX_REPORT.md)
- [x] 顯示 LiteLLM 別名對應與擁有者備註，涵蓋模型設定、助理模型頁籤、建立精靈與對話選單。 [驗收紀錄](reviews/UX_MODEL_ALIAS_NOTES_REPORT.md)
- [x] 由審核者補跑執行中 OEP 阻擋的 Web HTTP、真模型 Excel、安裝、升級及備份還原驗收。 （2026-11-24 復盤：結案，併入常設發行關卡，見 [復盤](reviews/TASKS_RETROSPECTIVE_2026-11-24.md)）

## 2026-11-22 升級與測試強化

- [x] 加入跨 schema 升級 fixture、失敗版本目錄回收與相對路徑診斷。
- [x] 強制隔離測試資料目錄，修正 MCP 測試結果與 Job 成員確認的交接。 [驗收紀錄](reviews/HARDENING_UPGRADE_TESTS_REPORT.md)
- [x] 由審核者在 OEP 關閉後驗收 `test:e2e:web`、`test:e2e:excel`、`test:install`、`test:upgrade` 和 `test:backup`。 （2026-11-24 復盤：結案，併入常設發行關卡，見 [復盤](reviews/TASKS_RETROSPECTIVE_2026-11-24.md)）

## Phase 3B 切片 1 助理台帳與跨版遷移

- [x] 建立內建助理、工作資料夾、會話歸屬、初始授權、資料分級及交辦額度設定。舊 Web、Telegram 與 BI 流程沿用原入口。
- [x] 以升級前多庫 fixture 驗證逐庫交易、重跑、資料列比對與檔案雜湊。 [多助理設計](design/PHASE3B_MULTI_AGENT_DESIGN.md) · [切片 1 驗收](reviews/PHASE3B_SLICE1_REPORT.md)
- [x] 由審核者補跑 `test:e2e:web`、`test:e2e:excel`、`test:install`、`test:upgrade` 和 `test:backup`。 （2026-11-24 復盤：結案，併入常設發行關卡，見 [復盤](reviews/TASKS_RETROSPECTIVE_2026-11-24.md)）
- [x] 後續切片完成執行隔離、通道與 BI 歸屬、助理設定介面，以及交辦、結果與通知流程。 （2026-11-24 復盤：結案，3B 全部切片已合併，見 [復盤](reviews/TASKS_RETROSPECTIVE_2026-11-24.md)）

## Phase 3B 切片 2 隔離執行與內建工具

- [x] 在隔離的 Windows Job 驗證固定版 OpenCode v2.3.2。SSE 可將 relay 注入的欄位傳至 MCP，測試也核對權限覆蓋、工具允許清單及工作台遮蔽。 [原始切片 2 探針](reviews/PHASE3B_SLICE2_REPORT.md)
- [x] 2a 依設計第 12 節驗證 SSE 契約，拒絕受管會話的非串流工具請求。建立會話權限、內建工具一次性票券，以及 Web 與 Telegram 共用的模型派送順位。 [2a 驗收](reviews/PHASE3B_SLICE2A_REPORT.md)
- [x] 2b 在正式 launcher 啟用內建 broker，遷移工作簿至受控檔案寫入，統一 Web、Telegram 與 MCP 的知識查詢授權。自訂 MCP 僅代理符合授權的遠端 HTTPS 工具，暫停本機與私人網路工具提供給助理，保留設定連線測試。完成隔離效能煙霧測試。 [2b 驗收](reviews/PHASE3B_SLICE2B_REPORT.md)
- [x] 由審核者補跑 `test:e2e:web`、`test:e2e:excel`、`test:install`、`test:upgrade` 和 `test:backup`。 （2026-11-24 復盤：結案，併入常設發行關卡，見 [復盤](reviews/TASKS_RETROSPECTIVE_2026-11-24.md)）

## Phase 3B 切片 3 通用通道及 BI 領域歸屬

- [x] 遷移兩個內建 Telegram 帳號、通道收寄件、游標與會話歸屬。啟動核對原 bot 與擁有者指紋，依助理語言回覆。 [切片 3 進度](reviews/PHASE3B_SLICE3_REPORT.md)
- [x] 抽出 BI 送審服務，保留原始收件、補件、審核與發布歸屬。依收件會話核對狀態、補件及發布通知。
- [x] 修正 Telegram 未來版本拒絕與升級測試的 SQLite 清理問題。已用隔離的 Windows fixture 驗證修正前後。
- [x] 通道設定 API 支援驗證、確認綁定、解除與改綁。合成第三個 bot 驗證專職會話、語言、忙碌時拒絕改綁、舊版通知目的地及輪詢衝突。
- [x] 合成 Telegram 經已配對且有 CSRF 保護的審核 HTTP API 驗證來源、核准、發布和原 topic 通知。來源不明的舊審核維持 BI 預設 topic。
- [x] 以共用工作台帳派送 Web 回合、Telegram 收件、BI 補件與送審、排程及立即執行。完成優先順序、租約、逾期、復原及擁有者處理 API。 [切片 3c 驗收](reviews/PHASE3B_SLICE3C_REPORT.md)
- [ ] 以 UUID 來源鍵支援新增帳號的 BI 收件。
- [ ] 開放新增帳號經擁有者確認後重送不確定的通知。
- [x] 切片 4 加入通道設定畫面與審核助理來源標籤。
- [x] 由審核者補跑 `test:e2e:web`、`test:e2e:excel`、`test:install`、`test:upgrade` 和 `test:backup`。 （2026-11-24 復盤：結案，併入常設發行關卡，見 [復盤](reviews/TASKS_RETROSPECTIVE_2026-11-24.md)）

## Phase 3B 切片 4 建立精靈、助理與通道畫面

- [x] 加入助理、工作資料夾會話及設定版本 API，保留主助理的既有路由。
- [x] 工作台新增助理列表、會話分組、精靈與詳情。主助理頭像及指示移至詳情，設定保留入口。
- [x] 顯示通道指派與審核來源。依助理選擇模型、讀取來源與外部工具，Skill 與助理排程保留後續入口說明。
- [x] 完成依序驗收、三次 Chromium 測試及 88 張雙語合成截圖。
- [ ] 擁有者複核驗收結果與合成截圖。 [切片 4 報告](reviews/PHASE3B_SLICE4_REPORT.md) （2026-11-24 復盤：需擁有者確認後結案，見 [復盤](reviews/TASKS_RETROSPECTIVE_2026-11-24.md)）

## Phase 3B 切片 5 交辦工具、台帳與預算

- [x] 將五張 STRICT 交辦表加入中央工作台帳。新版驗證既有工作與預算保留，並比對新增結構及空表。
- [x] 以固定 OpenCode 和合成 gateway 驗證主助理的交辦票券、封閉參數、請求鍵去重、額度保留及附件交接副本。
- [x] 接上正式派送與專職執行，包括 BI 待審收據、relay 與 broker 計量、時限、終態結算、取消與重啟對帳。
- [x] 在 Web 與 Telegram 主助理開放交辦工具，提供已配對的結果、事件、匯出、取消及雙語預算設定。 [切片 5 報告](reviews/PHASE3B_SLICE5_REPORT.md)
- [x] 切片 6 接上交辦結果卡、唯讀執行紀錄、取消、後續回合脈絡與原對話的完成及發布通知。[切片 6 驗收紀錄](reviews/PHASE3B_SLICE6_REPORT.md)
- [ ] 在 BI 專職助理的 Web 直接對話提供依會話授權的收件狀態與補件。
- [x] 由審核者補跑 `test:e2e:web`、`test:e2e:excel`、`test:install`、`test:upgrade` 和 `test:backup`。 （2026-11-24 復盤：結案，併入常設發行關卡，見 [復盤](reviews/TASKS_RETROSPECTIVE_2026-11-24.md)）

## Phase 3I 切片 1 分級、來源快照與交辦接單

- [x] 已配對工作台可分級工作資料夾、來源檔案與知識庫。檢查來源、版本、雜湊、權限及繼承分級後，固定這次選取的公開資料。
- [x] 外部幫手各自預設停用。Claude Code 需要擁有者確認商業條款。Web 主助理可使用已核准的清單識別碼接單，預設等待擁有者確認後才排隊。
- [x] 完成繁中與英文的分級、設定警示及交辦確認介面。中央台帳升至 v7，保留 3B 內部交辦。 [切片 1 驗收紀錄](reviews/PHASE3I_SLICE1_REPORT.md)
- [x] 由審核者補跑 `test:e2e:web`、`test:e2e:excel`、`test:install`、`test:upgrade` 和 `test:backup`。 （2026-11-24 復盤：結案，併入常設發行關卡，見 [復盤](reviews/TASKS_RETROSPECTIVE_2026-11-24.md)）
- [x] 切片 2 完成 Windows 隔離、原版 CLI 與供應商個別驗收。切片 3 完成已驗證的差異匯出、預覽及下載。 （2026-11-24 復盤：結案，由簡化隔離決策取代，擁有者驗收見 L274，見 [復盤](reviews/TASKS_RETROSPECTIVE_2026-11-24.md)）

## Phase 3I 切片 2 Windows 程序與 CLI 執行邊界

- [x] 合成 CLI 驗證執行前分級、額度扣抵、固定引數、隔離工作副本、Job 清理和變更雜湊。設定顯示雙語狀態與停用原因。 [切片 2 驗收紀錄](reviews/PHASE3I_SLICE2_REPORT.md)
- [ ] 由擁有者在 Windows 測試機驗收專用非管理員帳號、ACL 探測、原版 CLI 版本及登入。兩家幫手各自保持停用，直到個別驗證通過。 [擁有者決議](DECISIONS.md)
- [ ] 完成正式 scratch 容量限制、啟動與停止收據復原、交辦子會話及子 run。

## R22 對話附件

- [x] 對話與輸入區支援拖放檔案，輸入框可貼上檔案、截圖和文字。沿用上傳限制、資料分級與右側圖片預覽。 [驗收紀錄](reviews/UX_COMPOSER_DROP_PASTE_REPORT.md)
- [x] 由審核者補跑 `test:e2e:web`。 （2026-11-24 復盤：結案，併入常設發行關卡，見 [復盤](reviews/TASKS_RETROSPECTIVE_2026-11-24.md)）

## 助理與通道操作改善

- [x] 助理詳情與「更多」提供刪除。刪除會解除 bot 指派，保留唯讀會話，並支援還原。
- [x] 與建立精靈共用 Telegram token 設定和私人 `/start` 確認。通道清單提供狀態、管理、改派、更換 token 與移除。
- [x] 交辦上限提供三種預設，進階保留既有自訂值並以分鐘呈現時間。 [驗收紀錄](reviews/UX_AGENT_MANAGEMENT_REPORT.md)
- [x] 由審核者補跑 `test:e2e:web`、`test:e2e:excel`、`test:install`、`test:upgrade` 和 `test:backup`。 （2026-11-24 復盤：結案，併入常設發行關卡，見 [復盤](reviews/TASKS_RETROSPECTIVE_2026-11-24.md)）

## 聽寫與麥克風權限

- [x] 聽寫前請求麥克風權限，分別處理權限、裝置和語音服務錯誤，並提供雙語設定對話框。 [根因與驗收紀錄](reviews/UX_DICTATION_REPORT.md)
- [x] 依序通過 lint、型別檢查、單元與契約測試、發行建置、三輪 Edge 驗收、發行重現性和敏感資料掃描。
- [ ] 由審核者補跑 `test:e2e:web`，並在擁有者的 Edge 設定檔確認實際麥克風提示及語音服務狀態。

## 0.6.0 擁有者驗收第二輪

- [x] 通道設定逐列顯示使用中的助理，可從指定助理、詳情或建立精靈新增 Telegram bot。
- [x] 訊息選單和會話筆記可刪除筆記並保留評分，重新載入後會套用已儲存的結果。
- [x] 工程設定檔和原始碼可作為 UTF-8 附件，附加資料以等寬原始文字顯示。
- [x] 助理回覆的巢狀清單支援粗體、斜體、行內程式碼與連結。 [驗收紀錄](reviews/UX_OWNER_TEST_ROUND2_REPORT.md)
- [x] 由審核者補跑 `test:e2e:web`、`test:e2e:excel`、`test:install`、`test:upgrade` 和 `test:backup` 並合併。 （2026-11-24 復盤：結案，併入常設發行關卡，見 [復盤](reviews/TASKS_RETROSPECTIVE_2026-11-24.md)）

## Phase 3 遠端 MCP OAuth

- [x] 加入 OAuth 探索、原生瀏覽器授權、靜態與自動註冊、使用者範圍權杖保護、更新及登出。助理執行沿用 broker 的逐助理及工作資料夾權限。
- [x] 外部工具支援雙語 OAuth 設定、狀態、連線測試及 OpenCode JSON 匯入。環境變數佔位提示由擁有者自行填寫。
- [x] 完成依序驗收，包含三輪 Chromium、合成 HTTPS OAuth、原生隔離、交辦、重現建置及敏感資料掃描零命中。
- [ ] 由擁有者確認 Gmail 帳號和組織政策，並補跑 `test:e2e:web`、`test:e2e:excel`、`test:install`、`test:upgrade` 和 `test:backup`。 [驗收與 Gmail 操作](reviews/PHASE3_MCP_OAUTH_REPORT.md)

## Phase 3I 每個助理的模型來源

- [x] 助理詳情、建立精靈與對話模型選單分組顯示 Gateway 和外部來源。Web 台帳 v9 保留既有 Gateway 助理與模型。
- [x] 外部幫手設定與模型選取提供雙語登入視窗。合成驗證覆蓋兩家登入方式及登出，現行發行版依隔離狀態擋下外部執行。
- [x] 實作擁有者執行的安裝及解除安裝腳本、Windows 專用帳號、憑證儲存、ACL 探測及原版 CLI 邊界。自動測試使用合成身分，實機驗收由擁有者執行。
- [x] 外部來源助理使用一般 Web、Telegram 對話，Web 的一般交辦工具可選外部來源專員。送出與啟動檢查分級，Web 對話顯示回覆及可驗證下載的變更檔案，嚴格模式與逐次確認預設關閉。
- [x] Codex 與 Claude Code 預設透過 Windows 專用帳號執行官方 CLI 的訂閱登入。雙語視窗轉送登入連結、裝置代碼及一次性代碼提示，API 金鑰入口移至進階。支援取消、逾時、登出與一次性管理員設定提示。
- [x] 合成 CLI 登入契約、兩輪 Chromium、外部幫手兩項無須變更 ACL 的測試、交辦及發行重現性通過。敏感資料掃描零命中。
- [x] 修正合成訂閱契約在平行測試中的逾時。移除重複啟動的合成監督程序與回呼連線的等待時間，保留互動 CLI 與憑證保密驗證。
- [ ] 擁有者安裝官方 CLI 並更新專用帳號啟動程式，使用訂閱帳號驗收。審核者補跑使用限制權杖的外部幫手測試、Web HTTP、Excel、安裝、升級及備份。 [訂閱登入驗收紀錄](reviews/PHASE3I_SUBSCRIPTION_LOGIN_REPORT.md)
- [ ] 提供外部 CLI 的公開知識庫及受控檔案 MCP 工具，補齊 Telegram 外部來源的附件與交辦。 [模型來源驗收紀錄](reviews/PHASE3I_MODEL_SOURCES_REPORT.md)

## 0.7.0 對話附件上傳

- [x] 重現會話附件目錄遺失時的 JSON 上傳錯誤。補建受驗證的目錄，加入繁中與英文的錯誤訊息及去識別化的執行稽核。 [根因與驗收紀錄](reviews/FIX_PASTE_JSON_UPLOAD_REPORT.md)
- [x] 依序通過 lint、型別檢查、107 個測試、發行建置、三輪 Edge 驗收、發行重現性與敏感資料掃描。
- [x] 由審核者補跑 `test:e2e:web` 並驗收合併。 （2026-11-24 復盤：結案，併入常設發行關卡，見 [復盤](reviews/TASKS_RETROSPECTIVE_2026-11-24.md)）

## Phase 3 本機附件參照

- [x] 會話唯讀檔案與資料夾參照、分段讀取、檔案身分核對及分級。
- [x] Windows 選擇視窗、貼上路徑、超過上傳容量的指引及附加資料面板。
- [ ] 擁有者驗收原生選擇視窗前景、檔案總管與發行安裝／升級。 [驗證報告](reviews/PHASE3_FILE_REFERENCES_REPORT.md)

## OEP 0.8 整合

- [x] 合併本機附件參照、外部模型來源與遠端 MCP OAuth，保留三個分支的決策、需求與工作紀錄。
- [x] 中央 Web 台帳整合至 v11。合成的 0.7.0 v8、模型來源 v9 與兩種 v10 資料庫涵蓋升級、重複執行及遷移失敗回復。
- [x] 外部來源的 Web 對話及交辦對當回合選取的參照檢查範圍、分級與檔案身分，再建立隔離工作副本。
- [x] 依序通過 lint、型別檢查、116 個測試、發行建置、三輪 Chromium 與其餘整合驗證。敏感資料掃描零命中。
- [ ] 由審核者執行 Web、Excel、安裝、升級及備份驗收，並驗證真實帳號及桌面流程。 [整合驗證紀錄](reviews/INTEGRATION_0_8_REPORT.md)
- [x] 聽寫前請求麥克風權限，分別處理權限、裝置和語音服務錯誤，並提供雙語設定對話框。 [根因與驗收紀錄](reviews/UX_DICTATION_REPORT.md)
- [x] 依序通過 lint、型別檢查、單元與契約測試、發行建置、三輪 Edge 驗收、發行重現性和敏感資料掃描。
- [x] 由審核者補跑 `test:e2e:web`，並在擁有者的 Edge 設定檔確認實際麥克風提示及語音服務狀態。 （2026-11-24 復盤：結案，併入常設發行關卡，見 [復盤](reviews/TASKS_RETROSPECTIVE_2026-11-24.md)）
## Phase 3F Share Platform

- [x] 會員入口與 Bridge 設定、獨立憑證指紋、DPAPI 登入、登出與裝置登錄。合成 HTTPS 驗證。
- [x] 能力頁目錄、分類與搜尋、確切版本詳情、離線摘要與手動更新檢查。
- [x] 驗證並安裝純指示 Skill、Workflow 定義及 AEP 可攜式 Wiki。Skill 逐助理啟用，知識模型問答逐發布版本同意。
- [x] 預覽與私人送審 Skill／Workflow，查詢審核、撤回與對帳中斷提交。合成服務不含公司內容。
- [ ] 專用帳號與另一位審核者驗收實際部署。待公司 Bridge 路由、套件政策、MCP／Plugin 與一般知識上架合約、BI 讀者及離線租期確認。 （2026-11-24 復盤：Share Platform 即現有 AEP 市集，用戶端已合併；改為擁有者提供測試帳號後實機驗收，見 [復盤](reviews/TASKS_RETROSPECTIVE_2026-11-24.md)）
- [ ] 接 3E Workflow 執行與逐助理執行授權，以及支援 AEP 非純指示 Skill 所使用的工具。 [3F 驗收報告](reviews/PHASE3F_SHARE_PLATFORM_REPORT.md) （2026-11-24 復盤：Workflow 執行已在 3E/3F 整合完成，只剩 AEP 非純指示 Skill 工具，見 [復盤](reviews/TASKS_RETROSPECTIVE_2026-11-24.md)）

## Phase 3G BI 文件擷取
- [x] 在知識庫建置頁加入雙語「從文件建立卡片」，支援文字 PDF、核准的 HTTPS 網頁、文字、Markdown 及 HTML。
- [x] 讀取 BI export 的 schema 結構，分段呼叫 Gateway，逐欄驗證原文引文並檢查與發布卡片的重複。
- [x] 將通過驗證的卡片送交既有審核及發布，助理依知識庫讀取權限引用來源定位。 [擷取與展示紀錄](reviews/PHASE3G_BI_EXTRACTION_REPORT.md)
- [ ] 擁有者以候選版驗收實際公開網頁及本機樣本，審核者補跑 Web HTTP、Excel、安裝、升級、備份關卡。

## Phase 3G 切片 1 本機外掛安裝

- [x] 在能力頁選檔安裝，驗證 manifest 與 SHA-256，確認權限及相容性警告，支援啟用、停用、升級、回退與移除。
- [x] 啟動時重新驗證套件，停用發生變更的外掛並提供信任或重新安裝入口。工作台主功能與中央頁面支援繁中、英文和窄版鍵盤操作。
- [x] 加入空清冊遷移與升級對帳，使用合成外掛驗證安裝至移除。 [切片 1 報告](reviews/PHASE3G_SLICE1_REPORT.md)
- [x] 切片 1B 接通 Windows AppContainer、ACL、網路隔離及 Job 監督，驗證工作程序的取消、逾時和宿主異常退出。
- [x] 接通外掛資料、明確選取來源、Gateway、即時進度及擁有者審核，啟用時掛載頁面、右側面板、工作程序、審核類型和資料集宣告。 [切片 1B 合約](reviews/PHASE3G_SLICE1B_REPORT.md)
- [ ] 接通 BI 建置外掛、文件格式的可驗證轉檔、資料移轉計畫、3E 能力、`.oepkb` 成品流通及 Share Platform。
- [x] 由審核者整合 `integration/0.8`，補跑 `test:e2e:web`、`test:e2e:excel`、`test:install`、`test:upgrade` 和 `test:backup`。 （2026-11-24 復盤：結案，0.8 已整合，見 [復盤](reviews/TASKS_RETROSPECTIVE_2026-11-24.md)）

## Phase 3G BI 知識庫外掛

- [x] 整合 BI 文件擷取與外掛執行環境，中央 Web 資料庫升至 v12。修正 0.8 的 BI 檔案上傳回歸。
- [x] 提供雙語 BI 建置頁及無簽章安裝套件。從 PDF、網址、文字檔或 BI 匯出資料夾建立，經驗證、擁有者審核及發布。
- [x] 驗證助理可引用文件及 BI 匯出庫的證據，移除外掛並重開 adapter 後仍可問答。
- [x] 完成雙語流程截圖與有序驗證。兩輪 Chromium 零孤兒程序，發行重現性通過，敏感資料掃描零命中。
- [ ] 擁有者用本機 BI 匯出與實際 Gateway 驗收。審核者負責 Web、Excel、安裝、升級與備份關卡。 [展示與驗證報告](reviews/PHASE3G_BI_PLUGIN_REPORT.md)

## Phase 3G 掃描文件 OCR

- [x] BI 接受掃描 PDF、PNG 和 JPEG，逐頁辨識並保留頁碼、OCR 引文來源和辨識引擎。雙語建置頁顯示辨識方式與各頁狀態。
- [x] 驗證 Windows OCR、本機結果保留及 Gateway 圖片備援。Windows x64 bundled 發行內含渲染器與授權清單。
- [ ] 擁有者用實際掃描文件驗收。以已通過圖片探測的 Gateway 模型驗證真實模型辨識，檔案參照的 OCR 預覽另行評估。 [展示與驗證報告](reviews/PHASE3G_OCR_REPORT.md)

## 能力頁與本機 MCP

- [x] 在主功能提供雙語能力頁，集中安裝 Plugin、管理 Skill 和 MCP、預覽 Workflow，以及匯入已發布知識庫。
- [x] 接通 OpenCode 原生 Skill、主助理預設組合、逐助理授權與數量警告。接通本機 stdio MCP 的執行檔信任、簽章和雜湊檢查及逐工作區授權。
- [x] 通過焦點驗收及有序關卡，包含兩輪 Chromium、知識庫、Plugin、BI Plugin 合成資料、原生隔離、發行重現性及零命中掃描。
- [x] Phase 3E 工作流程首版。AEP 輸入繫結、條件、輸出檢查、隔離試跑、核准安裝、逐助理啟用及執行紀錄。重啟後標記中斷並可手動重跑。
- [x] R19 文字、PDF 與圖片 SOP 轉為可編輯的 Workflow 草稿，接續檢查、試跑與核准。
- [x] 移植 AEP `engineering/run-python` 與 `engineering/coding-change` 的 Windows 隔離、Gateway 與 Python 測試路徑。
- [x] Web 執行表單、工作流程設定及可重啟續行的檢查點。Telegram 使用逐步問題與確認，在同一綁定中續行。
- [ ] 補 AEP 的動態選項、Telegram 上傳／按鈕、語意執行路由和聊天卡片的完整嘗試紀錄。
- [ ] 補工程工作流程的外部來源助理與機密閘門、pytest 與其他測試環境，再移植 AEP 名片及 NCC 改善計畫。 （2026-11-24 復盤：名片與 NCC 已合併，只剩外部來源助理與 pytest 等測試環境，見 [復盤](reviews/TASKS_RETROSPECTIVE_2026-11-24.md)）
- [ ] 擴充 Workflow 的外掛／MCP 能力目錄與 AEP 進階參數及重試語意。
- [ ] 以 Windows Job 隔離並逐助理授權 Skill 腳本，接通 R20 產生與試用流程。
- [ ] 完成 `.oepkb` 匯出／匯入與 loopback HTTP MCP 信任，另由擁有者驗證實機 MXO。 [Phase 3E 驗證紀錄](reviews/PHASE3E_CAPABILITIES_V2_REPORT.md)
- [ ] 為 loopback HTTP MCP 建立可驗證的服務執行檔身分。以公司的 MXO AI MCP 與真實儀器完成擁有者驗收。
- [x] 審核者補跑 Web、Excel、安裝、升級及備份。 [能力頁驗證報告](reviews/UX_CAPABILITIES_PAGE_REPORT.md) （2026-11-24 復盤：結案，併入常設發行關卡，見 [復盤](reviews/TASKS_RETROSPECTIVE_2026-11-24.md)）

## Phase 3G BI Knowledge parity

- [x] 建立獨立 Convert、Ingest、Testing 階段與設定，支援全自動及可暫停的逐步執行。
- [x] 建立工作知識庫，重建匯出的 AEP 工作草稿，從附加資料編輯卡片並送審。
- [x] 讓已綁定並授權模型使用的 BI 助理搜尋卡片、跟隨關聯並引用核對過的來源。
- [x] 讓 Telegram BI 收件透過 IANA 時區排程及既有派送器轉檔、擷取並送審。 [合成驗收及展示](reviews/PHASE3G_BI_PARITY_REPORT.md)
- [x] 複核實際工作匯出及 Gateway，合併 OCR 與能力頁，完成審核者保留的關卡。 （2026-11-24 復盤：結案，0.10 已合併，擁有者驗收另列，見 [復盤](reviews/TASKS_RETROSPECTIVE_2026-11-24.md)）

## 0.10 整合驗證

- [x] 依序整合 Windows OCR、訂閱登入、Gateway 模型別名備註、能力頁和 BI Knowledge 1.2.0。OCR 選項隨 Convert 階段儲存，已綁定的助理可查詢從能力頁匯入的 BI 知識庫。
- [x] 驗證 Web v12 → v13 → v14 與知識庫 v3 → v4，涵蓋新建、0.9.0 資料、中間版本、重複遷移和失敗回復。
- [x] 通過有序自動關卡，包含三輪 Chromium、BI OCR、BI Plugin、BI parity、能力頁和標準及 bundled 發行重現性。 [整合與驗證報告](reviews/INTEGRATION_0_10_REPORT.md)
- [ ] 審核者驗收 Web HTTP、Excel、安裝、升級、備份和外部助理受限權杖測試。擁有者以實際 BI 匯出、掃描文件與受核准的即時服務驗收。

## 0.10 BI 匯出庫引用式問答

- [x] 依已發布卡片識別資料與欄位找回短引文，並保留原文與來源定位驗證。
- [x] 明定模型回覆的引用數量，格式或引文驗證失敗時重試一次。實際匯出驗收涵蓋英文、繁中、外掛移除及 BI 卡片查詢。 [根因與驗收報告](reviews/FIX_KNOWLEDGE_ASK_REAL_DATA_REPORT.md)
- [x] 修正即時 Gateway 的工具結構相容性，保留本機交辦參數驗證。實際匯出在外掛移除前後各有 9/10 題附核實引文，助理對話 1/1 通過。

## 助理網路查詢

- [x] 在 Web 與 Telegram 加入公開網頁讀取、Gateway 搜尋、助理開關、機密會話阻擋與查詢紀錄。
- [x] Gateway 未設定可用搜尋工具時，以獨立 Edge 設定檔提供本機搜尋。使用合成結果頁驗證引文、服務優先順序與機密會話阻擋，並提供雙語設定截圖。 [繁體中文](validation/assistant-web-tools/zh-TW-local-search.png) · [English](validation/assistant-web-tools/en-local-search.png)
- [x] 修正 1.0.11 對話查詢的接續搜尋與來源摘錄，並加入搜尋方式及測試結果。以合成模型、結果頁和來源頁驗證雙語對話、Telegram、服務失敗及機密會話阻擋。 [決策紀錄](DECISIONS.md#2026-11-26-助理搜尋後的來源查證)
- [x] 修正 1.0.12 本機搜尋失敗原因、Google 提示和可設定的單次備援。以合成結果頁和對話驗證原因代碼、備援引擎、測試搜尋和來源網址。 [決策紀錄](DECISIONS.md#2026-11-27-本機搜尋失敗原因與備援)
- [x] 網頁讀取改用 Edge 身分與壓縮解碼；被拒或需 JavaScript 的頁面改由一次性無頭 Edge 讀取，搜尋自動讀取改為 14 秒並回報失敗原因。以合成頁與真實公開網站（中央氣象署、AccuWeather、Wikipedia、BBC）驗證。 [決策紀錄](DECISIONS.md#2026-11-27-rendered-web-page-reading-and-its-security-model-1015)
- [ ] 改善共用 HTML 擷取器，去掉 Wikipedia 語言清單等導覽雜訊（BI 匯入也使用，需另行評估）。
- [ ] 下一版安裝後，由擁有者從正式環境測試搜尋，並確認一般對話可附上可點選的來源網址。
- [ ] 擁有者請 Gateway 管理員在 LiteLLM 設定一個搜尋工具並授權 OEP 的金鑰使用，再從「設定 → 模型 → Gateway」選為優先使用的搜尋工具。

## 對話訊息導覽

- [x] 在對話左側加入雙語訊息刻度、使用者與助理預覽、鍵盤跳轉及窄版隱藏。Chromium 合成會話涵蓋 520 則使用者訊息、歷史分頁、內容更新、切換會話及「跳到最新訊息」。 [決策紀錄](DECISIONS.md#2026-11-27-對話訊息導覽)

- [ ] 擁有者請 Gateway 管理員在 LiteLLM 設定一個搜尋工具並授權 OEP 的金鑰使用，再從「設定 → 模型提供者 → Gateway」選為優先使用的搜尋工具。

## 主功能與供應商設定

- [x] 收合主功能時隱藏能力入口，瀏覽器驗證按鍵導覽與重新載入。
- [x] 整合 Gateway 與外部幫手設定，加入模型篩選、預設星號、順序與啟用開關，沿用既有資料格式。
- [x] 保留搜尋測試與稽核、模型備註、外部幫手登入及執行限制和交辦額度。

- [x] 外掛事件信箱（雙向通訊）：驗證宣告與安裝同意、提供可調容量與派送上限、在外掛頁處理與重試事件。Web 遷移為 `028_plugin_events.sql`。
- [x] Git 知識庫發布區網試行（1.0.15，分支 `t3/git-kb-publishing`）：本機發布後自動存成 Git 提交，按「發布到 Git」才簽章推送；機密庫在設定、提交和推送時都拒絕；訂閱端每 2 分鐘檢查，驗證簽章、版本鏈、檔案摘要後才啟用，失敗時保留上一版；離線上限 7 天；每版重新同意模型使用，除非所有使用中的助理都設定自動跟版；助理只引用最近 90 天（每庫可設）且有日期的卡片。Web 遷移 030、知識庫版本 9。 [決策紀錄](DECISIONS.md#2026-11-27-git-知識庫發布區網試行實作)
- [ ] Git 知識庫：整合後由擁有者在已安裝的 OEP 走一次「發布到 Git → 另一台訂閱」（共享資料夾或內網 HTTPS Git 庫，合成資料）。
- [ ] Git 知識庫：Share Platform 目錄綁定（`KnowledgeCatalogBinding` 介面已留）與平台簽署的發布者名冊、伺服器端收件檢查、Cloudflare 對外存取，待公司 IT 核准後另案開發。
- [x] Bing 搜尋回不相關結果：搜尋前先取得匿名工作階段，並移除 Headless 識別。已在 1.0.14 發布並升級（2026-11-27），用已安裝的程式實測真實 Bing 正常。
- [x] 介面用語（1.0.15）：設定的「LLM/Agent Provider」改為「模型提供者」，英文改為「LLM Provider」；所有中文「助理」改為「智能體」，英文不變（DECISIONS 2026-11-27）。已套用到網頁介面、伺服器訊息、Telegram 回覆與使用指南，分支 `t3/oep-1015-final-terminology-dialog`。
- [x] 新增專案視窗整理（1.0.15）：拿掉「能力」框與「產出 Excel 檔」、拿掉「測試指令」、加上 MCP 群組、可指定 Git repo、加上「執行電腦」（目前只有這台電腦，保留 ProjectHost 接口）（DECISIONS 2026-11-27）。Web 遷移 `031_project_repo_host.sql`；設計見 [ASSISTANT_PROJECT_FOLDER](design/ASSISTANT_PROJECT_FOLDER.md#git-repository-and-run-on-host-1015)。
- [ ] 技術負責人在已安裝的 OEP 走一次新增專案：用合成 Git 庫測試「複製到空資料夾」與「使用現有資料夾」，並確認瀏覽器關卡。
- [x] 建立專案時專職智能體名稱改為選填，留空自動以專案（repo／資料夾）名稱命名（1.0.15，DECISIONS 2026-11-27）。
- [x] 預設 Skill 補上 agent-browser（OEP 專用 Edge）與 searxng-search（新增 SearXNG 搜尋來源，未設定時退回現有搜尋）（1.0.15，DECISIONS 2026-11-27；實作見 DECISIONS 2026-11-28 Part B，分支 `t3/persistent-edge-searxng-skills`）。
- [x] 預設 Skill 加 web-test（OEP 專用 Edge：開頁、操作、檢查、截圖），供 Workflow 製作驗證網頁步驟（1.0.15，同上分支）。
- [x] SearXNG 不靠 Docker：OEP 用內建 Python 在本機背景執行，做為備援搜尋來源（DECISIONS 2026-11-28；同上分支）。
- [x] 網頁讀取改用 OEP 專用的持久 Edge 設定檔（無頭、1440×900），遇到人機驗證或登入時把視窗交給擁有者；連結閱讀面板可用 `ownerInitiated: true` 讀任何主機（DECISIONS 2026-11-28 Part B；同上分支）。
- [x] 連結閱讀面板使用 `ownerInitiated: true`，面板與聊天透過 `GET/POST /api/web/browser-handoff` 顯示交接訊息與「繼續」按鈕。交接結束後自動重新讀取面板中的網址。
- [ ] 技術負責人：執行 bundled 發行、安裝、升級、瀏覽器關卡（含 `OEP_TEST_BUNDLED=1` 的 determinism，確認 vendor/searxng 與授權檔），並在已安裝的 OEP 實際走一次交接視窗與 SearXNG 設定頁。
- [ ] 公司內部發布前請法務確認 SearXNG（AGPL-3.0）與 curl_cffi 內含函式庫的授權處理；若要符合 Wikimedia 規範，可設定 `OEP_SEARXNG_CONTACT` 為公司聯絡方式。
- [ ] 桌面程式（Electron 薄外殼）：今天交代事項完成後開始；先合併封裝評估報告（4199919），再做原型（評估 3–5 人日）並在乾淨 Windows 11 驗證（DECISIONS 2026-11-28）。
- [ ] 放寬中文畫面語言檢查：只抓整句未翻譯英文，不抓個別英文詞（擁有者 2026-11-28：中英混用沒關係）。
- [x] 外部幫手支援 Gemini CLI（與 Claude Code、Codex、Cursor 同一套隔離／登入／限制），桌面版與瀏覽器版都要可用（擁有者 2026-11-29）。分支 `t3/add-gemini-cli-helper`：固定 npm 套件與 node.exe、Google 登入轉送與 API 金鑰、複本執行與時間上限、Web v32、設定與選單，假 CLI 測試通過。見 [決策紀錄](DECISIONS.md#2026-11-29-gemini-cli-runs-from-a-pinned-npm-tarball-on-a-pinned-nodeexe)。
  - [x] ~~擁有者／系統管理員：以 `Setup-OEPExternalHelper.ps1` 固定 Gemini 版本~~ 不再需要：1.0.23 起幫手直接執行，見下方「1.0.23 外部幫手直接執行」。
  - [ ] 技術負責人：審查後跑 `test:e2e:desktop`（需發行建置，本分支未跑）與 install／upgrade／backup 關卡，再合併。
- [x] 新增專案未選資料夾時建立 `<根目錄>\<專案名稱>`，Git 儲存庫複製到 `<根目錄>\<儲存庫名稱>`（擁有者 2026-11-29）。
- [x] 「附加」選單支援「Git 儲存庫」唯讀引用，「專案與資料夾」可管理已引用項目（擁有者 2026-11-29）。
- [x] 自訂 MCP：針對首回合首次連線在送出 HTTP 前的 peer ownership 逾時，重新建立並核驗連線。合成回歸檢查模型只收到一次請求。表單「工作資料夾」預設為執行檔所在資料夾。
- [ ] 由擁有者以原 MXO MCP 驗收 1.0.18 重啟後的首回合。1.0.16 現場紀錄只有耗時及模型呼叫數，Doctor 現可提供該次階段與原因。
- [ ] 讓技術負責人能把自己的測試瀏覽器安全地配對到已安裝的 OEP（目前配對連結只送到預設瀏覽器），以便自行在 GUI 上驗收。

## 1.0.15 外掛收件規則

- [x] 在外掛清單驗證收件來源、輸入條件、worker 和設定，並於安裝時向擁有者顯示。
- [x] 接通 Telegram 與 Web 的共用派送器，保存待選、缺設定與停用收件，沿用受控 worker。
- [x] 在 BI Knowledge 1.6.5 宣告既有收件來源，沿用收件台帳、排程與審核。 [開發指南](guides/OEP_應用程式開發指南.md)
- [x] 外掛收件採用 Web 遷移 `027_plugin_intake.sql`，升級比對保留 1.0.13 的專案設定。

## 外掛開發者工具

- [x] 評估 1.0.12 外掛契約，交付可匯入的作者 Skill、Hello 範本、驗證及打包命令與繁中指南。 [能力評估](reviews/PLUGIN_SDK_ASSESSMENT.md) · [開發指南](guides/OEP_應用程式開發指南.md)
- [ ] 確認正式發行信任模型，若採用簽章，設計僅當機有效的開發金鑰與辨識標籤。
- [ ] 訂定版本化通用 RPC、工作區及助理授權，接通套件 Skill／Workflow 與宣告式結果元件。
- [ ] 規劃通用資料集合、審核及宿主控制的資料遷移與回退。

## 1.0.15 助理排程

- [x] 加入雙語排程表單、逐助理能力篩選、工作流程輸入、五種執行頻率，以及暫停和恢復。
- [x] 儲存操作核准，執行時查核權限，並從執行紀錄開啟對話及工作流程檢查點。
- [x] 沿用既有補跑期限及工作佇列，保留 BI 排程與紀錄，新增 Web 遷移 `029_scheduled_tasks.sql`。
- [x] 外掛事件信箱透過 `dispatchAgentTask` 呼叫 `AgentTaskRunner.runAgentTask`。執行時只沿用安裝已核准的操作，新增操作等候擁有者核准。
- [x] 知識庫建置清理（1.0.15，見 DECISIONS 2026-11-27）：刪除來源與卡片；「評估型」欄位不需原文引用；每個待處理問題附處理按鈕；修好卡片刪不掉的問題；移除舊格式與資料夾匯入。
- [x] 已發布知識庫介紹頁（1.0.15）：編輯應用描述、排名、使用案例及開發者，隨 .oepkb 匯出及匯入。技術資訊與模型管理移到「進階」。

## 1.0.15 整合

- [x] 依序合併外掛信箱、助理排程、BI 知識庫清理、Git 知識庫發布、Marketplace 外掛／MCP、Sales OI 工作流程。BI Knowledge 1.6.5 同時包含收件與清理。
- [x] Web 連續使用 027–030。Knowledge 7–9 分別加入介紹、BI 工作副本刪除紀錄和 Git 版本收據。
- [x] 在 Git 發布的「進階」加入「重新產生發布金鑰」，顯示新指紋和重新核對提醒。
- [x] 依序通過整合驗證，含 Web 26 → 30、Knowledge 6 → 9、新建資料庫與回退。 [關卡結果](HANDOFF.md#oep-1015-integration)
- [ ] 技術負責人執行瀏覽器、安裝、備份、Windows、Excel 和發行關卡。

## 1.0.17 桌面版外部幫手修正

- [x] 外部幫手檢查改為依序執行；「全部重新檢查」不再讓檢查程式拒絕其中兩個（DECISIONS 2026-11-29）。
- [x] 服務啟動或重新啟動後，自動在背景重新檢查已啟用的外部幫手。
- [x] 隔離檢查失敗時，設定頁顯示原因：另一作業進行中、尚未設定、設定屬於其他帳號或資料夾、存取探測未通過、逾時。
- [x] 桌面版 e2e 以假的檢查程式驗證三個幫手、設定頁顯示、重新啟動後自動檢查、Gateway 搜尋工具與模型「儲存並套用」。
- [ ] 技術負責人在擁有者電腦安裝 1.0.17，按「全部重新檢查」，記下每個幫手顯示的原因；若仍不可用，依原因處理（例如重新執行設定指令碼）。
- [ ] 「無法讀取 OEP 的回覆」在隔離環境未重現；若擁有者再遇到，取得 `%LOCALAPPDATA%\OEP.desktop\logs\service.log`。
- [x] 1.0.x 同事預覽：模型提供者頁開著時開啟「外部幫手」預覽，會立刻載入幫手列（原本只顯示「公司 Gateway」）。
- [x] 桌面版 e2e 測試視窗開在畫面外，不搶焦點。
- [x] 外部幫手改用各家官方標誌（OpenAI、Claude、Cursor，另備 Gemini），NOTICE 加入商標聲明。
- [x] 重建 `OEP-1.0.17-windows-x64-desktop-setup.exe`（未簽署，見 HANDOFF 2026-11-29）。

## 內建智能體自建能力（B0 已實作，已合併到 `t3/integ-1018-b0`）

- [x] 設計與差距分析：[OEP_AGENT_CAPABILITY_BUILDER](design/OEP_AGENT_CAPABILITY_BUILDER.md)（DECISIONS 2026-11-29）。
- [x] 擁有者決定設計第 7 節 D1–D12（全部照建議，DECISIONS 2026-11-29）。
- [x] B0 共用提案層（對話提案 → 待確認卡片 → 既有表單）。整合時改用 Doctor 的 `ChatProposals` 為唯一一層，B0 的 `Proposals` 與 `/api/proposals` 已移除；介面見 [OEP_PROPOSAL_LAYER](design/OEP_PROPOSAL_LAYER.md)（DECISIONS 2026-11-29「One chat proposal layer」）。
- [x] 整合：建造送審綁定草稿雜湊、送出訊息的已配對畫面、15 分鐘到期、重新啟動或取消配對即失效；Telegram 回合不再提供建造工具（無配對可綁定），仍可用沙箱 Python。建造卡片也進入新訊息徽章。
- [ ] 整合驗證（2026-11-29，`t3/integ-1018-b0`）：lint、typecheck、scan、test:desktop（32/32）、test:release:determinism（1/1）、test:compliance（3/3）一次通過；`npm test` 359/359、test:e2e:builder 6/6、test:e2e:capabilities 12/12 在單獨重跑時通過（第一輪與其他測試同時跑時失敗）。test:e2e:browser 整組兩輪都沒過（第一輪 Git 路徑過長，第二輪新專案對話框逾時），五個檔案逐一單獨跑都通過；需在較空閒的機器上整組重跑一次。
- [x] B0 智能體建造工具：目錄、格式、草稿寫入、靜態檢查、試跑、送審（附證明包）、狀態；Workflow、Skill（新增與修訂）、外掛。沒有任何核准、安裝或授權工具。取代 C7／C8 的「只提案」需求（Skill 修訂沿用既有 `skill_revisions`，不另建 migration）。
- [x] B0 專案隔離 Python：每個專案一個環境、AppContainer 無網路、單一程序、記憶體／CPU 時間／CPU 比率／時間／輸出上限；擁有者匯入 wheel（雜湊、授權、結構檢查、鎖定檔）；內部鏡像設定先留空殼。
- [x] B0 內附資料分析套件組（numpy、pandas、python-dateutil、tzdata，加上既有 openpyxl）：bundled 與 desktop 發行，授權與雜湊寫入 THIRD_PARTY_LICENSES、SBOM 與發行清單。解壓後 57.8 MiB。
- [x] B0 `oep_logkit` 與 Skill `oep-log-analyzer`、`oep-workflow-builder`（整合時改為預設 Skill 第 4 組，第 3 組是 21 個公開 Skill）；`oep-skill-creator` 改用建造工具，既有安裝只在仍是 1.0.17 原版時更新（記號 `oep-skill-creator-builder-v1`）。
- [x] B0 測試：`tests/contract/{builder,python-env,logkit}.test.ts`、`npm run test:e2e:builder`（AppContainer 沙盒、50 MB log、從對話建 Workflow 與 Skill，由測試在 Chromium 扮演擁有者核准）。
- [ ] 技術負責人：跑 install、upgrade、backup、windows、excel、`test:release:bundled` 關卡，並實測 bundled／desktop 安裝包大小（估計 bundled ZIP 增加約 58 MiB，desktop setup.exe 約 11 MiB）。
- [ ] 技術負責人／法務：確認 numpy Windows wheel 內含的 GCC runtime（GPL-3.0-or-later WITH GCC-exception-3.1）與 msvcp140 可內附發行（已寫入 license-allowlist 理由）。
- [ ] 擁有者實機：在已安裝的 OEP 用一份真實格式（去識別）的測試 log 走一次 `oep-log-analyzer` 與從對話建 Workflow → 卡片 → 預覽 → 核准。
- [ ] B0 未完成：對話中超過 75 秒的沙盒分析改為非同步工作（目前每次呼叫 75 秒上限，因 broker 工具逾時）；Workflow 能力 `coding/run-python@1.1.0`（Workflow 內使用資料分析套件與 logkit）；沙盒輸出改專案檔時走專案變更提案。（新訊息徽章與預設 Skill 更新已在整合時完成。）
- [ ] B1–B3 依設計第 6 節。

## OEP 1.0.18 自助服務與 Doctor

- [x] 隨發行包建置版本化文件索引，主要助理使用 `oep_docs_search`，設定可開啟本機文件引用。
- [x] 以 `ChatProposals` 準備專案及五種安裝要求，透過擁有者的待確認卡片帶入原有操作。
- [x] 顯示 11 類去識別化診斷、設定定位、外部幫手設定命令，以及問題回報包預覽與下載。
- [x] 與 B0 合併聊天提案介面（`t3/integ-1018-b0`，DECISIONS 2026-11-29「One chat proposal layer」）。
- [ ] 驗收正式市集與四種 CLI 的安裝來源。第三方 Skills 發行是另一工作項目。

## 1.0.18 專案工作區終端機（已實作）

- [x] 專案對話下方輸入區可切換「AI 對話 / 終端機」（決策見 DECISIONS 2026-11-29）
- [x] 擁有者可在專案資料夾開啟 PowerShell、命令提示字元或已安裝的 Git Bash。每個專案最多四個終端機，切回對話會保留分頁及輸出。
- [x] 擁有者可選取輸出並選「傳送到對話」，將文字加入草稿。智能體無法讀寫終端機。
- [x] 桌面版與瀏覽器版皆使用同一組本機配對驗證。關閉分頁、解除綁定或停止 OEP 會終止終端機程序。

## 對話中安全輸入密鑰（分支 `t3/secure-chat-secret-entry`）

- [x] 智能體用 `oep_request_secret` 提出要求，存放位置只限三種：既有工具伺服器的憑證欄位、公司 Gateway 金鑰、專案密鑰（名稱規則與保留名稱見決策）。對話出現「需要輸入密鑰」卡片，擁有者在遮罩輸入框輸入，可顯示／隱藏，按「儲存」或「取消」。 [決策](DECISIONS.md#2026-11-29-secure-secret-entry-bounded-waits-and-the-request-input-card) · [介面](design/OEP_PROPOSAL_LAYER.md#secret-entry-request-input)
- [x] 內容直接送到 `/api/chat-proposals/<id>/secret`（配對、CSRF、Origin 檢查、16 KiB 上限、不接受查詢字串），立即加入遮蔽清單；不寫入對話、提案稽核、記錄、Doctor 回報或模型請求。智能體只得到 `saved`、`cancelled`、`expired`，卡片仍開著時得到 `waiting`。
- [x] 專案密鑰存在 Windows 認證管理員 `OEP/PROJECT/<專案>/<名稱>`；`projectSecretEnvironment(projectId)` 供專案終端機使用。專案設定（專案資料夾分頁）只列名稱，可「更換」「刪除」。
- [x] Telegram、委派、排程、智能體任務與外掛事件回合不提供此工具；`oep-doctor` Skill 與回合提示都說明「不要請擁有者把密鑰貼到對話」。
- [x] 合約測試（`tests/contract/secret-entry.test.ts`）與 Chromium 端對端測試（`tests/e2e/secret-entry.test.ts`，繁中與英文，含取消），已加入 `test:e2e:browser`。
- [ ] 專案終端機開啟時呼叫 `projectSecretEnvironment` 設定這些變數（專案終端機工作項目）。
- [ ] 刪除專案時一併刪除它的專案密鑰（後續）。
- [ ] 在安裝版實際走一次：工具伺服器憑證與 Gateway 金鑰儲存後，從「設定」重新啟動並確認生效。

## 1.0.18 預設 Skills（設計第 4 節，分支 `t3/bundle-default-skills`）

- [x] 從五個公開 repo 的固定 commit 取件，21 個 Skill 收進 `apps/adapter/default-skills/`，各附 `LICENSE` 與 `ATTRIBUTION.md`；`third-party-skills.json` 記錄來源、雜湊、本地改動與未收檔案。重建方式：`scripts/skills/vendor-default-skills.mjs`（只讀已下載的封存檔，不連網）。 [決策](DECISIONS.md#2026-11-29-default-skills-for-1018-implemented)
- [x] 逐 Skill 安全審查：未見提示注入、外洩、關閉安全或下載執行遠端程式的內容。planning-with-files 移除 frontmatter 的 hook 指令並不收 `scripts/`、`evals/`；codemap 不收單元測試；可執行腳本一律改為 `.txt` 唯讀原始碼。
- [x] 需要終端機的 Skill 頂端加 OEP 說明（改用專案檔案工具、沙箱 Python、外部幫手，或只適用外部幫手），上游原文不改。
- [x] `defaults.json` 第 3 組（`since: 3`）：程式開發與規劃類 14 項預設啟用，其餘 7 項安裝但不啟用；每項加 `category`，能力頁依類別分組顯示。
- [x] Hermes 系統化除錯補 superpowers 四項附件；升級時只更新仍等同 1.0.17 原廠內容、未修訂、未分享的副本（一次性記號 `hermes-systematic-debugging-references-v1`）。
- [x] 發行包 `THIRD_PARTY_LICENSES.md`、`NOTICE`、SBOM 依清單加入五個上游專案；determinism 測試逐檔核對雜湊。
- [ ] 技術負責人跑 install、backup、Windows、Excel、release:bundled 關卡，並在安裝版確認能力頁分組、超過 20 項提示與模型探索成本（設計第 4 節）。
- [ ] 擁有者確認預設啟用範圍：目前 verification-planning、ai-estimates、slim-simplify、step-back、deanchor、reflect、frontend-design 為「安裝但不啟用」。
- [x] 採用選項 B，每回合批次檢查 Skill。主智能體啟用 26 項時，7 次實測的中位數從 4,797 ms 降至 136 ms，Windows 檢查程序從 53 次降為 2 次（含共用資料夾檢查）。 [決策](DECISIONS.md#2026-11-29-batch-skill-checks-on-each-turn-option-b)
- [x] 預設安裝保留同名 Skill 時，在能力頁以繁中及英文顯示提示。
- [ ] 已修訂的 Hermes 副本由擁有者從能力頁匯入新版（設計第 4 節，尚未實作）。

## 1.0.18 integration follow-ups

- [x] (Likely cause found in the 1.0.21 integration: a slow netstat peer check on post-outcome reads; fixed. Watch the installed app.) Intermittent first-turn `turn-reconciling` (indeterminate after the prompt was sent) seen once in a full `test:e2e:capabilities` run on 2026-11-29 (Workflow approval test, first turn of a fresh runtime). Three later full runs with turn diagnostics passed 12/12 and did not reproduce it. Capture the reason with OEP Doctor's startup phase record if it recurs in the installed app.
- [ ] Async sandbox Python jobs (calls from chat stop at 75 s for now).
- [x] Rerun `test:e2e:excel` once the company Gateway is reachable: passed on 2026-11-30 against main 887b89d (contains all of 1.0.20), 5 of 5 consecutive real-Gateway attempts verified.
- [ ] Give the bundled `oep-doctor` Skill a Skills page category (it shows uncategorized on 1.0.19).
- [x] 1.0.18 integrated; installed as 1.0.19 on the owner PC on 2026-11-29 with the Doctor status fix (see HANDOFF).

## 1.0.21 B1-B

OCR、欄位擷取與內網網頁（分支 `t3/ocr-fields-intranet-workflows`）。 [決策](DECISIONS.md#2026-11-30-b1-b-ocr-and-field-extraction-oepocr100-oepextract-fields100) · [網頁決策](DECISIONS.md#2026-11-30-b1-b-workflow-website-steps-limited-to-declared-origins-d6)

- [x] `oep/ocr@1.0.0`：圖片或 PDF 轉成文字行與位置。先用 Windows OCR；只有使用公司 Gateway 的智能體、且模型探測通過時才用 Gateway 圖片模型（D12）。工作流程上傳可選 PDF。
- [x] 隔離 Python 透過 `documents.ocr`（`oep_ocr.recognize(...)`）呼叫 OCR；BI 外掛原本的 `bi.ocr` 照常可用。
- [x] `oep/extract-fields@1.0.0`：欄位定義（名稱、型別、範例），回傳值、位置與信心；信心不足的欄位自動產生檢查點表單請人確認，確認後才繼續。
- [x] 範例工作流程「問卷擷取」與「名片匯入」，從「能力 → 工作流程 → 新增 → OCR 範例」匯入為草稿，照一般流程試跑、核准、授權；預設不啟用。
- [ ] 舊的名片 Workflow（`business-cards/add-card`）仍用原本的讀取方式，未改用欄位擷取（理由見決策）。
- [x] 產生的工作流程可以操作內網網頁：宣告來源允許清單（協定、主機、連接埠），安裝審核時顯示；清單外的網址、轉址與頁面請求一律擋下；送出資料的步驟需要檢查點同意；在 OEP 專用 Edge 執行，需要登入時交給擁有者。
- [x] Skill `oep-test-harness-builder`（預設第 5 組，安裝但不啟用）；`oep-workflow-builder` 補上 OCR、欄位與網頁步驟（既有安裝只在仍是 1.0.18 原版時更新，記號 `oep-workflow-builder-ocr-web-v1`）。
- [x] 測試：合約 `extract-fields.test.ts`、`default-skills.test.ts`；端對端 `document-ocr.test.ts`（`test:bi-ocr`）、`workflow-web.test.ts`（`test:e2e:web-edge`）、`ocr-workflows-browser.test.ts`（`test:e2e:capabilities`，繁中與英文）、`builder-sandbox.test.ts` 新增 OCR 一項。
- [x] 整合時確認預設 Skill 組號：B1-A 的 `oep-office-automation` 改為第 6 組，測試 Skill 留在第 5 組（見 1.0.21 整合）。
- [ ] 擁有者實機：在已安裝的 OEP 用合成問卷與名片圖片走一次範例工作流程；用一個真實內網網站（只讀）走一次網頁步驟與登入交接。
- [ ] 智能體的建造試跑不能附上傳檔，OCR 工作流程目前只能在 `oep_python` 測處理邏輯，再請擁有者用合成圖片試跑（後續可讓試跑使用沙箱輸出檔）。
- [ ] 既有步驟的錯誤碼（例如 `business-card-input`）在一般工作流程中仍顯示為通用失敗，只有新步驟的錯誤碼會正確回報（後續）。

## 1.0.21 整合（分支 `t3/integ-1021`）

B1-A（主機權限與 Office）合併到已含 B1-B 的 main。 [決策](DECISIONS.md#2026-11-30-1021-integration-of-b1-a-and-b1-b)

- [x] 解決 9 個檔案的衝突，兩邊功能都保留；`oep-office-automation` 為預設第 6 組（Main 啟用），`oep-test-harness-builder` 為第 5 組（不啟用）；新安裝與 1.0.20 升級都會補上兩者，合約測試涵蓋。
- [x] `oep-workflow-builder` 同時說明 Office、OCR、欄位與網頁步驟；只更新仍為 1.0.18 原版的副本。
- [x] 查出能力頁兩項失敗的原因（忙碌時 netstat 對等檢查超過 750 ms，回合結束後兩個讀取沒有重新驗證），已修正並補合約測試。
- [x] 查出終端機「複製」檢查逾時的原因（對話重新整理會把「已複製」重設為「複製」；main 也會發生），已修正並補瀏覽器測試；同一測試在重新載入後等待對話清單。
- [ ] 同一個工作流程不能同時用 Office 與 OCR／欄位／網頁步驟（沿用 B1-A 規則），是否放寬由擁有者決定。
- [ ] 一般對話的程式碼「複製」按鈕（`markdown.js`）也會在重新整理時失去「已複製」提示，尚未處理。
- [x] B1-C（智能體隔離終端機）已整合至 `t3/integ-1021-c`。保留 Office、OCR、欄位擷取與網站步驟。 [決策](DECISIONS.md#2026-11-30-integrate-the-b1-c-isolated-agent-terminal)
- [x] Web v34 升級至 v36 並保留既有提案。主機權限沿用 035，隔離終端變更提案使用 036。
- [x] 12 道整合關卡皆通過。Lint 檢查 792 個檔案，型別檢查通過，掃描 1,637 個檔案無命中。測試 391/391、Builder 12/12、Capabilities 22/22、Browser 23/23 加兩支獨立腳本、Web Edge 12/12、BI OCR 6/6、Desktop 32/32、Release determinism 1/1、Compliance 3/3。


## 1.0.22 Gateway detection gap found on the colleague PC

- [ ] 1.0.21 setup only configures OEP from a handoff file or a gateway pack. A gateway that was already installed by hand (LiteLLM on 127.0.0.1:4000, no handoff file) is not detected, so OEP shows 「憑證未設定」. This was found on the colleague PC on 2026-11-30.
- [x] 1.0.22 must find an existing LiteLLM gateway automatically, using generic signals only (`apps/adapter/src/llm-gateway/detect.ts`, [decision](DECISIONS.md#2026-11-30-detect-a-hand-installed-litellm-gateway-1022)):
  - the process listening on the gateway port that was started with `--config <dir>\litellm-config.yaml`, then `<dir>\.env` for `LITELLM_MASTER_KEY`;
  - a scheduled task whose action runs a refresh script inside that folder;
  - AEP's gateway home.
- [x] Read only the key line, then store it in Credential Manager; write a handoff file without the key for later upgrades.
- [x] Re-run detection from Settings with a 「偵測本機 Gateway」 button (also in the first-run setup dialog), not only during setup.
- [x] Add a test with a fake process or command line and a temp folder (`tests/contract/gateway-handoff.test.ts`, 4 new tests).
- [x] Gateway health ping: max_tokens 16 → 512, because reasoning models returned empty text and showed as unhealthy (colleague PC: gpt-5.5, gpt-5-mini).
- [x] Detect a hand-installed LiteLLM gateway from the process on 127.0.0.1:<port> (`--config <dir>\litellm-config.yaml`, key in `<dir>\.env`), or from scheduled tasks that run scripts in that folder. Accept only the loopback health URL.
- [ ] Owner: on the colleague PC, press 「偵測本機 Gateway」 (or rerun setup) and confirm one chat turn.


## 1.0.21 chat turn 409 regression (branch `t3/fix-chat-turn-409-regression`)

- [x] Reproduce on a copy of the owner's 1.0.21 data with a fake gateway: long existing conversations failed with relay 409 because OpenCode's auto compaction sent a nonce-less summary request. [Decision](DECISIONS.md#2026-11-30-turn-off-opencode-auto-compaction-1021-chat-turns-failed-with-relay-409)
- [x] Turn off OpenCode auto compaction in the generated config; the relay's turn limits bound history.
- [x] Regression test `tests/e2e/long-conversation.test.ts` (in `test:e2e:browser`): fails without the fix, passes with it.
- [x] Check other assistants (project assistants, BI) and the instrument MCP path through a fake on the copy.
- [x] External helpers: same `issue: setup` as 1.0.20, no regression; the owner still needs the admin setup.
- [ ] Release 1.0.22 (or 1.0.21.x) with the fix, then re-upgrade the owner's PC and run one turn in an old long conversation.

## 1.0.22 內建 LLM Gateway

在 OEP 安裝程式中內建 AEP 的 LLM Gateway（分支 `t3/add-built-in-llm-gateway`）。 [套件決策](DECISIONS.md#2026-11-30-built-in-llm-gateway-package-and-runtime-1022-implemented) · [套件出貨決策](DECISIONS.md#2026-11-30-ship-the-built-in-gateways-wheels-inside-the-desktop-release-recommended-and-implemented) · [授權](DECISIONS.md#2026-11-30-built-in-gateway-license-check) · [安裝整合](DECISIONS.md#2026-11-30-setup-integration-of-the-built-in-gateway) · [區域網路與設定卡片](DECISIONS.md#2026-11-30-lan-option-and-settings-card-implementation) · [使用指南](guides/OEP_內建LLM_Gateway指南.md)

- [x] 移植 AEP `src/llm_gateway`（861d0c0）為 `workers/python/oep_gateway`：不含公司網址預設值；金鑰 `sk-oep-` 只產生一次；離線環境、串流修補、`hosted_vllm/`、Kerberos 登入憑證更新、狀態與啟動／停止／測試／更新。Python 單元測試 32 項（`tests/python/gateway`，由 `tests/contract/llm-gateway-python.test.ts` 執行）。
- [x] 安裝程式偵測順序：交接檔 → AEP Gateway → OEP Gateway → 4000 健康檢查；都沒有時安裝內建 Gateway（建立 Python 環境、產生金鑰、登入時自動啟動、第一次取得登入憑證），再沿用既有流程填入 OEP 設定。
- [x] `oep-gateway.json`（放在安裝程式旁、不含密碼）嚴格驗證；沒有時設定頁請使用者輸入一次上游網址。
- [x] 區域網路選項：互動安裝跳出繁中／英文是否視窗，靜默安裝讀 `allowLan`；防火牆規則只限網域與私人網路、同一子網路，以提升權限的輔助腳本加入；拒絕時維持只供本機。
- [x] 設定卡片（設定 → 模型提供者 → 內建 LLM Gateway）、Doctor 欄位、對話失敗訊息（未執行／啟動中）。
- [x] 套件出貨：106 個固定雜湊的 wheel 隨桌面版發行（141.2 MB，解開 435.3 MB），授權逐一檢查，4 項加入允許清單待擁有者確認。
- [x] 合約測試 `tests/contract/llm-gateway.test.ts`；瀏覽器測試 `tests/e2e/llm-gateway-browser.test.ts`（繁中與英文，加入 `test:e2e:browser`；另有 `test:e2e:llm-gateway`、`test:llm-gateway`）。
- [x] 擁有者確認允許清單的 4 項授權（email-validator、regex、RestrictedPython、numpy 2.5.1）：已接受，允許清單標為 owner accepted。
- [x] 發行建置 `build:desktop`（0.0.0 測試版）打包成功：安裝程式 360.2 MiB（先前約 229 MiB），安裝後 868.3 MiB，內容與發行清單一致。
- [x] 實機煙霧測試（假上游、連接埠 4317）：用真的 106 個 wheel 與內建 Python 建立環境 18 秒，Gateway 60 秒內開始服務；模型清單、對話、Anthropic 格式串流（含空 choices 區塊）、錯誤金鑰被拒、測試與停止都正常；紀錄不含金鑰、憑證，也沒有連到 raw.githubusercontent.com。此測試找到並修正了啟動指令參數順序的錯誤。
- [ ] 在乾淨的公司電腦用真的 `oep-gateway.json` 走一次安裝、登入憑證更新、對話與 LAN 開關。
- [ ] `test:install` 在本機被已安裝並執行中的 OEP 擋下（「偵測到正在執行的 OEP 或 OpenCode」），未依規定停止它；需在 OEP 停止時重跑。
- [x] OEP 升級時更新自己的 Gateway 環境：套件檔一律更新；`wheels.json` 改變時先停止 OEP 啟動的 Gateway、重建環境再啟動（金鑰、設定與自動啟動保留；其他產品的 Gateway 不動）。
- [x] 解除安裝 OEP 時保留 Gateway 的登入自動啟動（擁有者決定，其他電腦可能在使用；行為不變，見[決策](DECISIONS.md#2026-11-30-license-allowlist-and-oep-uninstall-owner-decisions)）。
- [x] Gateway LAN choice when a gateway already exists. Desktop setup offers local-only and LAN choices for both new and existing OEP built-in gateways. Both choices can reuse another detected local gateway with its existing network settings. [Installer choice](DECISIONS.md#2026-12-01-choose-the-gateway-during-desktop-setup)

## 1.0.23 外部幫手直接執行（分支 `t3/run-helpers-without-isolation`）

擁有者決議外部幫手以擁有者的 Windows 帳號直接執行，不需系統管理員設定。 [擁有者決議](DECISIONS.md#2026-11-30-external-helpers-run-directly-as-the-owner-without-appcontainer-isolation-owner-decision) · [實作決策](DECISIONS.md#2026-11-30-how-external-helpers-run-directly-implementation-of-the-owner-decision-above) · [使用指南](guides/OEP_設定與能力.md#外部幫手claude-codecodexcursorgemini)

- [x] `external-direct.ts`：依設定路徑 → 常見安裝位置 → PATH 找 CLI，以一般子程序在本次工作資料夾執行；保留一次一項檢查、時限、輸出上限、清理用 Job（`helper-process-job.ps1`）。
- [x] 登入：找到 CLI 即可登入（Claude 訂閱、Codex、Cursor、Gemini），使用 CLI 自己的登入流程；保留登出與狀態檢查。Codex API 金鑰由 CLI 保存，其他三者讀使用者環境變數。
- [x] 移除 AppContainer 隔離、管理員設定腳本、Doctor 的「準備安裝命令」畫面與聊天工具、嚴格模式與幫手分級阻擋；含密鑰的內容仍不送出（`external-secret`）。
- [x] 設定與登入對話框只留一行中性說明；Doctor 回報找到與否、登入與否及版本。
- [x] 測試：PATH 上的假 CLI 在工作資料夾直接執行、未設定即可登入、對話框無分級文字、狀態不含隔離、取消時結束整個程序樹。
- [ ] 技術負責人：`test:e2e:desktop` 需發行建置，本分支未跑（測試已改為以設定路徑的假 CLI 驗證）。
- [ ] 在同事電腦（1.0.22 → 1.0.23）安裝真的 Claude Code，從 OEP 登入並跑一次交辦，確認無需系統管理員步驟。

## 1.0.22 移除 1.0.18–1.0.21 的權限與確認關卡（分支 `t3/remove-gates-detect-gateway`）

擁有者指示：OEP 不加限制，資料分級由其他系統負責。逐項清單見 [決策](DECISIONS.md#2026-11-30-remove-the-1018-1021-gates-implements-the-owner-directive-above)。

- [x] 主機權限：Office 與資料夾直接使用本機絕對路徑；不需在設定建立權限，安裝工作流程不再逐項勾選。1.0.21 的權限 ID 仍可用，設定頁只列出供移除。
- [x] Office：寫回原活頁簿與 Outlook 草稿不再確認（對話與工作流程皆然，無人值守也可執行）；Outlook 仍只存草稿。
- [x] 智能體終端機：移除確認碼；新增 `cwd: "folder"` 在專案資料夾執行一般程式；不以系統管理員執行、不允許下載後直接執行。
- [x] 工作流程網站步驟：不再限制網站清單，送出資料的步驟不必先有檢查點；`file://` 仍擋下，試跑仍只規劃送出。
- [x] 資料分級：標籤只顯示，不再擋模型、外部助手、OCR 模型、附件、專案與委派。
- [x] 草稿檢查：不再擋私有 IP 與內部主機名稱；密鑰規則與 `npm run scan` 不變。
- [x] 對話提案卡：一次點擊即可取得並匯入；Skill 安裝、wheel 安裝與建立專案不再有第二次確認；安裝來源可用內網主機。工作流程「核准」「執行」不再跳出確認視窗。
- [x] Relay：模型呼叫未提供的工具時，丟棄該呼叫並以一句說明結束回合，不再讓整個回合失敗。
- [x] 留給擁有者決定的同類關卡已在 1.0.23 移除（見下方「1.0.23 gate audit」與[決策](DECISIONS.md#2026-11-30-remove-the-remaining-gates-for-1023-implements-the-owner-directive-above)）。
- [x] 內建 Skill 說明（vendored Skills）已改為描述專案資料夾終端機（1.0.23）。
- [ ] 在已安裝的 OEP 走一次：用絕對路徑讀寫合成 Excel、存 Outlook 草稿、在專案資料夾執行 `node --version`、內網網站步驟。
- [x] 關卡（每項各用新的 OEP_DATA_DIR，依序執行）：Lint 檢查 832 個檔案；型別檢查通過；測試 438/438；掃描 1,680 個檔案無命中；Builder 12/12；Capabilities 13/13 與 9/9；Browser 9 個測試檔 25/25 加兩支獨立腳本；Sales orders 18/18；LLM Gateway 36/36；LLM Gateway 瀏覽器 1/1；Desktop 35/35。
- [x] Browser 關卡的 390 px 筆記按鈕失敗已查出根因：relay 改為丟棄未提供的工具呼叫後，資料夾寫入回合多一則說明訊息，改變對話高度，使「跳到最新」浮動按鈕緊貼筆記按鈕；Chromium 的觸控校正把點擊吸到該按鈕。測試改為等版面穩定、點按鈕上半部（1 px 觸控範圍），斷言不變。

## 1.0.23 gate audit (tech lead, before handing the build to the owner)

Branch `t3/integ-1023`. [Decision](DECISIONS.md#2026-11-30-remove-the-remaining-gates-for-1023-implements-the-owner-directive-above)

- [x] Merge `t3/remove-gates-detect-gateway` into 1.0.23 (union of both gate removals; the helper isolation path stays removed).
- [x] Claude Code helper: drop the 「已確認條款」 (termsConfirmed) requirement before enabling.
- [x] External helpers: `confirmEachRun` removed, with no extra prompt; no enable warning, no project-file turn confirmation, no Telegram `/confirm`.
- [x] Search the code for approve/confirm/permission/classification/allowlist/preview/admin-setup gates, and remove every one that stands between the owner and the work; listed in DECISIONS. Removed: plugin consent checkbox, Marketplace install confirms and MCP consent, project-folder checkboxes, BI assist confirmation, agent-browser submit codes, public-only model web reads, confidential refusals in Knowledge Git, `.oepkb` and Marketplace, the Marketplace private address and path refusal, five second confirmations and the scheduled-task action approval step; the `externalAgents` preview defaults on.
- [x] Vendored Skill notes updated for the folder terminal, intranet browsing and Office without permission IDs.
- [x] Gates on `t3/integ-1023` (each with a fresh OEP_DATA_DIR, run serially): lint 822 files; typecheck passed; test 437/437; scan 1,670 files, 0 hits; builder 12/12; capabilities 13/13 and 9/9; browser 9 test files 25/25 plus two standalone scripts; sales-orders 18/18; llm-gateway 36/36; e2e llm-gateway 1/1; external-helpers 15/15; delegation 4/4; bi-ocr 6/6; web-edge 12/12; plugins 21/21; knowledge 3/3; desktop 35/35. The first full run found 7 tests still expecting removed gates or pre-merge relay/OCR behavior; they were updated (see commit messages) and rerun.
- [x] Remove per-edition knowledge model consent (D7), allow relabelling from confidential, remove the Skill count warning and document-preview link prompt, and enable the agent browser in scheduled runs. [Decision](DECISIONS.md#2026-11-30-remove-five-more-1023-gates)
- [x] Verify `t3/remove-remaining-gates` with a fresh data directory for each serial gate. Lint checked 824 files, typecheck passed, unit and contract tests passed 440/440, and the scan checked 1,672 files with 0 hits. Knowledge passed 3/3, capabilities 13/13 and 9/9, browser 26/26 plus both standalone scripts, scheduled tasks 1/1, Web Edge 12/12, BI parity 2/2, desktop 36/36, and Marketplace 14/14. The Windows reruns used a copied release root and isolated fixture paths. Browser fixtures now use the configured release root and check terminal output that may scroll out of view.
- [ ] Walk through a fresh-data install in the GUI: Gateway, chat, helper sign-in and use, image paste, project terminal, Workflow, marketplace install. Anything that blocks or needs an extra setting is a bug.
- [ ] Helper discovery gaps for 1.0.24, found on the colleague PC:
  - accept `.ps1` launchers;
  - search PATH for `agent` as well as `cursor-agent`;
  - check the Gemini CLI under nvm, Volta and pnpm.
  - Show a one-click 「安裝說明」 with the official install command when a CLI is missing.

## 1.0.24 overnight acceptance plan (owner request, 2026-12-01)

- [ ] Full gates on 1.0.24 on the development PC (parts 1 and 2), including the packaged desktop e2e with no skips.
- [ ] Upgrade the colleague PC to 1.0.24, then run these GUI acceptance runs there, with real files kept on that PC only:
  - [ ] BI Knowledge on the owner's seminar folder: convert → ingest → apply cards → testing → push → install knowledge → ask a question.
  - [ ] SDE weekly report Workflow runs. (2026-12-04 owner: verify the v2 report — read-only, XLSX + Markdown — on the company test PC right after 1.0.46 is installed there. Needs the T3 link reconnected and the repository list from the owner. The port already matches the latest AEP change, ea466a85 from 2026-10-26.)
  - [ ] Business-card analysis and organization chart run.
  - [ ] SOP plus small supplements produce the Sales OI workbook. The owner copies the SOP and mapping files to the test PC's `Downloads\OEP-test\` folder.
  - [ ] Sales OI pivot Workflow runs.
- [ ] MXO AI MCP: add the owner's MXO MCP executable (in the OEP-test folder on the colleague PC) as a custom MCP in 1.0.24, list its tools, grant it to an assistant, and run help-documentation queries in chat (no instrument writes).
- [ ] Coding capability check on the colleague PC, in 1.0.24:
  - An agent writes 2–3 small coding exercises with hidden acceptance tests.
  - It creates an OEP project for each one using the default coding assistant.
  - It asks the assistant in chat to solve each exercise, then runs the acceptance tests.
  - Record pass or fail, turns, time, the helper or model used, and any OEP friction.
- [ ] Morning report in HANDOFF: results with evidence (structural only), failures with root cause and fix status.
- [ ] Helper install on enable: when the owner turns on Cursor Agent or Gemini CLI and the CLI is missing, show a dialog that installs it on the owner's click. Cursor uses its official Windows installer; Gemini uses `npm install -g @google/gemini-cli` when Node is present. Then re-check.
- [ ] (Owner prefers this, 2026-12-01) Evaluate using Cursor's SDK (`@cursor/sdk`, which T3 Code bundles in-process) instead of the cursor-agent CLI: license, redistribution terms, and how sign-in works. If allowed, Cursor works without any CLI install.

## 1.0.24 BI review, publishing and folder conversion (branch `t3/fix-bi-review-publishing-convert`)

Owner reports on 1.0.23 (desktop, colleague PC). [Review and publishing](DECISIONS.md#2026-11-30-bi-card-review-bulk-buttons-and-publishing-on-1023-owner-report-not-reproduced) · [Convert files and folders](DECISIONS.md#2026-11-30-convert-files-and-whole-folders-on-the-bi-page)

- [x] Card review bulk buttons: replayed with real pointer presses in Chromium and Electron 45.5.0 (desktop window settings), Knowledge list and BI page, 600–1480 px; not reproduced, no breaking commit in review or publish code since 1.0.20.
- [x] Hardening: apply/exclude wait for a running domain or Markdown save instead of being dropped; a save refused because the review changed reloads it and keeps the selection.
- [x] Publishing: approve and 發布 work in both paths; stays one click plus the existing confirmation.
- [ ] Owner: send the text shown after the failed click and after 發布, and whether Electron's "Prevent this app from creating additional dialogs" was ticked.
- [ ] Tech lead decision: drop `safeDialogs: true` in the desktop shell (a ticked box makes every later confirmation, including 發布, return false silently), or move the BI publish confirmation into the page.
- [x] Convert: native 「選擇檔案…」 and 「選擇資料夾…」; DOCX, PPTX, XLSX projected on the host; PDF, PNG/JPEG (OCR), HTML, text as before; legacy .doc/.ppt reported per file.
- [x] Recursive folder conversion: hidden/system/dot/lock files skipped, links and junctions never followed, one file at a time with progress, stop, per-file results and summary; 2,000-entry limit.
- [x] Tests: contract `bi-source-batch` (projection, walker with junction and hidden/system files, batch results and cancel); e2e `bi-plugin` (12-card bulk buttons and publish with pointer clicks; folder and picked-file conversion); Skill assistant helper count fixed (three turns since 583909d).
- [x] Gates (each with a fresh OEP_DATA_DIR, run serially): lint 828 files; typecheck passed; test 444/444; scan 1,676 files, 0 hits; e2e bi-plugin 14/14; bi-extraction 7/7; bi-ocr 6/6; bi-parity 2/2; plugins 21/21; e2e knowledge 3/3; e2e browser 10 test files 26/26 plus two standalone scripts (first run stopped on a stale preview-choice count from a828e88, fixed and rerun); desktop 36/36.
- [ ] Walk through on the installed desktop build: pick a real-looking synthetic folder with .pptx/.docx, convert, ingest, review with the bulk buttons, publish.
- [ ] Session file chips above the composer: a composer attachment removed with × must not appear in the session file list. Each chip in that list also gets its own × to remove the file from the session. Reported by the owner on 1.0.24, 2026-12-01.

## Composer assistant settings button (branch `t3/composer-assistant-settings`)

Owner request: open the current session assistant's settings from the composer.

- [x] Gear button 「智能體設定」/「Assistant settings」 right after 「開始聽寫」. It opens the same right-side settings panel as the sidebar ⋯ → 設定, for the session's assistant (project assistants included), on the 基本 tab. Disabled without a session; shown when dictation is off.
- [x] Chromium test `composer-assistant-settings` (main and project assistant sessions, zh-TW and en, 390 px and 1440 px, keyboard focus, light and dark) added to `test:e2e:browser`.
- [x] Gates (run serially, fresh data and temp folders): lint 833 files; typecheck passed; test 447/447; scan 1,682 files, 0 hits; e2e browser 12 test files 29/29 plus two standalone scripts.
- [ ] Walk through the button in the installed desktop build after the next upgrade.


## 2026-12-01 Follow-up to the 1.0.24 acceptance run

- [x] Keep a working Gateway during setup and manual detection. Require a healthy local listener and a key that can list models before applying a local connection.
- [x] Cover restart with a handoff status file and preserve the paired browser session when applying Gateway settings.
- [x] Ingest converted folder sources in one build and review. Cover the resulting undated cards through Git publish, subscribe, bind and cite.
- [x] Distinguish Git editions in Knowledge and assistant choices. Remove the Knowledge and Git publish prompts and label unconfigured benchmark questions.
- [x] Enlarge composer thumbnails and remove discarded draft uploads from session files.

### Office conversion, sales mapping and weekly report

- [x] Convert picked Office files up to 500 MiB and report per-file results. Cover a 525-slide synthetic deck with large embedded media and an oversized text projection.
- [x] Read the main stream of NTFS files with DLP and Zone.Identifier tags. Cover the sales mapping path, project preview and collected helper output with synthetic data.
- [x] Use existing named company Workflow credentials and identify missing weekly-report settings in the step log.
- [x] Use modern Windows folder dialogs and accept pasted BI folder paths.
- [x] Windows worktree gates with isolated test data. Lint checked 833 files, typecheck passed, unit and contract tests passed 459/459, and the secret scan checked 1,682 files with 0 hits. The synthetic sales Workflow passed 4/4 with the tagged mapping workbook.
- [ ] Repeat the live acceptance steps using the updated build on the owner's PC.
## 2026-12-01 1.0.24 acceptance fixes (branch `t3/fix-acceptance-workflow-mcp`)

[Decision record](DECISIONS.md#2026-12-01-fix-seven-1024-acceptance-findings-workflow-build-mcp-chat-helpers-contacts)

- [x] A4 Workflow build from attachments: 30 min default turn limit, progress-aware limit, relay idle timeout and frame cap, kept drafts with 「繼續建置」. Tests: `turn-progress` (fake slow model and slow stream), `web-turn-limits`. Turn limit part superseded on 2026-12-01: OEP sets no turn limits (see the section below).
- [x] Custom MCP: trusted on add or edit, legacy untrusted servers adopted at start, changes applied without a restart, MCP restart keeps pairing. Tests: `mcp-adopt`, `tests/e2e/custom-mcp-live.ts` (pinned OpenCode), updated `custom-mcp-browser.ts`.
- [x] 409 `turn-pending`: next message queues behind the running turn; composer retries. Test: `chat-turn-queue`.
- [x] Workflow draft runs on the owner's Run click and is installed by that run. Test: `workflow-run-draft`; e2e `capabilities` adjusted.
- [x] External helpers get the project folder by default. Tests: `helper-project-folder`, e2e `external-helpers`.
- [x] Business card contacts export as vCard and CSV. Test: `business-card-export`.
- [x] OpenCode unavailable notice clears once OpenCode is back. Test: e2e `opencode-recovery-browser` (in `test:e2e:browser`).
- [ ] Live re-check on the company test PC with 1.0.25: A4 Workflow build from the .docx and .xlsx, MXO MCP add without trust or restart, a quick follow-up message, helper project turn, contact export opened in Outlook and Excel.
- [ ] Root cause of the ~20 s `turn-pending` window was not reproduced offline; confirm on the test PC that the follow-up now waits and runs.

## 2026-12-01 Windows setup integrity and cold startup

- [x] Verify the published ZIP once, check extracted and copied file metadata, and promote a same-volume staging directory by rename.
- [x] Skip a matching installation. Support explicit selective repair through setup and Windows maintenance, with journal recovery.
- [x] Reopen OEP through Explorer when setup stopped it. Continue a progressing OpenCode startup and cancel it on an explicit stop.
- [x] Measure before and after with a synthetic 7,955-file release. Exercise NSIS silent no-op and detached repair restart, archive corruption, selective replacement, and a slow Windows Job. [Decisions and timings](DECISIONS.md#2026-12-01-verify-windows-release-archives-once)
- [x] Isolated verification passed lint (835 files), typecheck, the full suite (457/457), scan (1,684 files, zero hits), desktop contracts (42/42), upgrade and rollback (5/5), and backup and restore (1/1).
- [ ] Verify the released installer and its first start on the PC that encountered the slow scan.

## 2026-12-01 Desktop gateway installation choice

- [x] Offer local-only, LAN sharing, and remote in one English and Traditional Chinese gateway dialog. Default to the working connection, or to local-only on a fresh PC. Report a refused LAN elevation on the finish page.
- [x] Keep the remote connection, open Gateway settings on first start when a remote connection is needed, and preserve remote credentials for reuse when switching to a verified local gateway.
- [x] Support silent keep and sidecar mode presets. Record the mode in the setup log. Cover the dialog defaults, explicit local selection, the once-per-root handoff, and LAN changes on an installed built-in gateway. [Decision](DECISIONS.md#2026-12-01-choose-the-gateway-during-desktop-setup)

## 2026-12-01 No OEP turn limits (owner decision, branch `t3/remove-chat-turn-limits`)

[Decision record](DECISIONS.md#2026-12-01-oep-sets-no-turn-limits-owner-decision-supersedes-the-30-min-turn-limit)

- [x] Remove the turn time limit, tool call limit, progress grace and turn extensions from every chat path (Main and other assistants, BI, builder, external helper turns, Telegram, scheduled agent instructions, plugin event turns). Saved limits are dropped silently; settings keep only 「對話歷史」.
- [x] External helpers run without an OEP deadline or Claude `--max-turns`; the helper settings no longer show those fields.
- [x] Relay: a model request stops only after 10 minutes without any bytes; the 10 minute total cap is gone.
- [x] Stop keeps the partial answer and lists the drafts; 「繼續建置」 also appears after a manual stop or a failed turn.
- [x] Tests: `turn-without-limits` (a silent fake-model turn runs past a saved 5 s limit; Stop ends a turn and keeps its partial answer and drafts; a failed turn offers its drafts; the relay arms no total deadline), `web-turn-limits`, updated e2e for delegation, external helpers, custom MCP and the browser settings and slow-turn Stop.
- [x] Gates with isolated data under `.phase0/tmp`: lint, typecheck, `npm test` 474/474, scan 0 hits, e2e delegation 4/4, external helpers 16/16 + 4/4, Telegram 9/9, scheduled tasks 1/1, plugins 21/21, builder 12/12, MCP passed.
- [ ] Pre-existing on this PC, same on unchanged main: e2e capabilities 10/13 (two Python Workflows report "NO TESTS RAN", one browser checkpoint wait times out) and `web-browser.test.ts` failing at the Git attachment fetch (after the changed sections had passed). Check on a clean environment.
- [ ] Follow-up: a second Telegram message in the same conversation still expires if the running turn takes longer than the 120 s intake deadline.
- [ ] Live check on the owner's PC: a long Workflow build runs past 30 minutes and Stop ends it with drafts kept.
## 2026-12-01 Built-in gateway port fallback

- [x] Install the built-in gateway for setup choices 1 and 2 and from Settings. Keep a running built-in gateway's port on upgrade and use the first free port from 4100–4199 if another program occupies 4000.
- [x] Apply the chosen port to the LAN rule, built-in handoff, setup finish page and Settings. Keep the built-in key in `gateway.env` and verify the selected gateway before switching.
- [x] Adopt an existing third-party local gateway with choice 3. Open the built-in settings card when its initial connection needs upstream configuration or sign-in. [Decision](DECISIONS.md#2026-12-01-let-the-built-in-gateway-coexist-with-another-local-gateway)

## 2026-12-01 Repair first-launch gateway setup

- [x] Save the stopped built-in gateway connection on first launch, start it when signed in, and offer Windows sign-in from chat and Model Providers.
- [x] Keep **Edit connection** as the connection action. Retain unsaved input, normalize the address, and show the timed background test after saving. [Decision](DECISIONS.md#2026-12-01-connect-oep-to-the-built-in-gateway-on-first-launch)
## 2026-12-01 Automatic helper checks and install on enable (colleague report on 1.0.31)

[Decision](DECISIONS.md#2026-12-01-check-helpers-automatically-and-install-any-missing-helper-when-it-is-turned-on-colleague-report-on-1031)

- [x] Check all four helpers at OEP start and when the provider list opens; show 「正在檢查」 instead of 「尚未檢查」; the sign-in dialog checks by itself.
- [x] 「啟用」 always clickable: missing CLI → install for the current user (Codex: npm or the official GitHub Windows build; Claude Code: native installer, npm fallback) → recheck → enable → sign-in dialog when not signed in.
- [x] Install failures state the reason (network, blocked, permission) with the manual install guide link.
- [x] Gates (speed mode, isolated `OEP_DATA_DIR` under `.phase0/`): lint, typecheck, helper contract tests 17/17, `test:e2e:external-helpers` 16/16 + 8/8, `helper-install-browser` 2/2, `web-browser.test.ts` passed (its external helper section also had two checks for limit fields removed earlier by the turn-limit change; corrected).
- [ ] Live check on a colleague PC without the CLIs: Codex and Claude Code install from the switch, including a PC where npm or GitHub is blocked.

## 2026-12-01 Gateway setup follow-up

- [x] Import upstream settings and the referenced local credential. Retain a working connection until the built-in gateway passes health and authenticated model discovery.
- [x] Bring the owned gateway choice to the foreground. Remove the LAN rule through Windows elevation when switching to loopback and show a retry in Model Providers if the rule stays enabled.
- [x] Check lint, typecheck, gateway tests (54/54), Gateway settings contracts (9/9), desktop installer contracts (4/4), and Gateway browser tests (3/3) with isolated data. Compile NSIS and extract a synthetic payload.
- [ ] Check Windows sign-in and firewall elevation on the PC that reported the setup problem.

## 2026-12-01 Workflow builder reliability after live A4 on 1.0.32 (branch `t3/fix-workflow-builder-reliability`)

[Decision record](DECISIONS.md#2026-12-01-workflow-builder-reliability-after-live-a4-on-1032-sales-oi-from-an-sop)

- [x] Relay: buffer streamed completions with merged text and argument pieces (64 MiB raw, 16 MiB text, 65,536 frames; was 2 MB raw). Accept frames without choices or index, nulls, repeated tool identity and a missing `[DONE]` after a finish reason. Record a fixed `issue` code per model request. Tests: `poc-gateway` (a 4 MB tiny-frame tool call, stream variations, failure codes).
- [x] Unusable arguments of an offered OEP tool come back to the model as `tool-arguments-invalid` with the reason, the tool's own explanation and its fields. The turn no longer ends at 「OEP did not run the requested tool」. Unknown tools, disallowed Skills and smuggled transport fields are still dropped. Test: `tool-tickets`.
- [x] Builder: `oep_build_write` `append` for parts, any-language trial case names, error messages with the next step. A `sales-orders` template that passes the check, built from the local hand-built sales-orders browser script when present. Field-level check findings (JSON position, step inputs, bindings, browser actions, each Sales OI rule). Builder Skill refresh for the untouched 1.0.22–1.0.32 copy. Tests: `builder` (2 new), `default-skills` (1 new).
- [x] E2E `tests/e2e/builder-sop.test.ts` (in `test:e2e:builder`), pinned OpenCode and a synthetic model following a synthetic SOP: an invalid builder call, a call cut off mid-JSON, a placeholder draft and a 2.4 MB tiny-frame write in two parts all come back as readable results. The same turn ends with a draft that passes the check and holds open, filter, search and `read_table` steps. With the old relay behaviour the turn stops after 3 of 10 calls.
- [ ] Live re-check A4 on the company test PC with the next build: the same SOP and mapping produce a draft that passes the check in one turn, with the CRM steps (from the template and the local sales-orders profile). Then trial it, run it and compare the workbook with A5. Record the `issue` codes in `gateway.jsonl` if any request still fails.
- [x] Gates with isolated data under `.phase0/`: lint (849 files), typecheck, `npm test` 500/500, scan (1,698 files, 0 hits), `test:e2e:builder` 13/13, `test:e2e:capabilities` 13/13 + 9/9.
- [ ] Pre-existing, same on unchanged HEAD `9be8a01`: `test:e2e:sales-orders` 14/15 (EPERM removing the test folder after its assertions) and `test:contract:native:isolation` 4/5 (the broker test times out; it waits for refused calls to fail the turn, probably outdated since the 2026-11-30 note behaviour; not investigated).
## 2026-12-02 Sales OI build and run after live A4 on 1.0.34 (branch `t3/builder-template-browser-fixes`)

[Decision record](DECISIONS.md#2026-12-02-sales-oi-build-and-run-after-live-a4-on-1034-template-draft-attachments-browser-step-budgets)

- [x] Builder: `oep_build_from_template` (sales-orders) and `oep_build_patch` (six operations, all or none). Skill, format and template guide updated; Skill refresh for the untouched 1.0.33/1.0.34 copy. Tests: `builder` (2 new), `default-skills` (1 new).
- [x] Relay: the second cut-off call of a tool in a turn is answered with "your call was cut at N bytes; use oep_build_from_template or append parts ≤ 8 KB". Test: `tool-tickets` (1 new).
- [x] Attachments: each turn lists earlier attachments of the conversation; trial uploads by ID or file name; upload parameters given as attachments are staged.
- [x] Browser step `session` (A5's signed-in profile, Windows sign-in for step and identity sites, window and wait from the hand-built script); the template sets it. Failure detail (action, target, page, wait) in the run log, the run panel and trial logs.
- [x] Budgets: owner runs with a browser step or the Sales OI workbook get 600 s and 16 MiB; failures name the budget (`workflow-budget-time`, `-steps`, `-models`, `-data`) with its limit.
- [x] E2E `tests/e2e/builder-template.test.ts` (in `test:e2e:builder`; pinned OpenCode, synthetic model, three turns: two cut-off calls then the exact guidance, template plus patches to a passing check, turn 1 outside the history window and its attachment used by turn 3 trials by ID and by name). E2E `tests/e2e/browser-session.test.ts` (in `test:e2e:sales-orders`; real Edge and the synthetic CRM with single sign-on: a template draft reads 500 orders, over the old 96 KB budget, in the signed-in profile and writes the workbook; a missing target fails with action, target, page and wait; a run out of time names `workflow-budget-time` and the action).
- [ ] Live re-check A4 on the company test PC: build from the SOP and mapping in Main (expect `oep_build_from_template` and patches, no repeated cut-offs), trial with the mapping attached earlier, then run the draft as owner: the CRM read must sign in like A5 and finish within 600 s; compare the workbook with A5. If it fails, read the failed step's reason and detail in the run panel.

## 2026-12-02 SOP Workflows: plan first, then OEP builds (branch `t3/sop-plan-build-flow`)

[Proposal](design/PROPOSAL_SOP_PLAN_THEN_BUILD.md) (owner approved 2026-12-02) · [Decision record](DECISIONS.md#2026-12-02-plan-sop-workflows-first-then-assemble-them-on-the-server-owner-approved-proposal)

- [x] `oep_build_plan`: structured plan (steps with capability and template step, values known or missing, open questions, SOP edits, `build_directly`) stored on the build with revisions; template defaults, CRM dates and the attached .xlsx filled by OEP.
- [x] `oep_build_assemble`: template + plan values + plan edits + check + trial with the conversation's attachments in one call; failures name the patch operation, the check findings, or the trial step, action, target and page.
- [x] Chat plan card (zh-TW/en) with 「照這個計畫建置」 (sends the sentence; not a gate) and edit-by-reply; result card with Run (from the build record) and the compare-with-an-existing-report hint.
- [x] Builder Skill (refresh of the untouched 1.0.36 copy), format guide and template guide: plan first for SOP requests.
- [x] Tests: `builder` contract (2 new), `default-skills` (1 new), `tests/e2e/builder-plan.test.ts` (in `test:e2e:builder`: SOP → plan with missing values and a question → owner edit by reply → 「照這個計畫建置」 → assemble and trial pass in one conversation; "build directly" in one turn), `tests/e2e/build-plan-browser.test.ts` (in `test:e2e:browser`: the card in both languages at 390 px, edit by reply, button, Run opens the run panel).
- [x] Gates: lint (876 files), typecheck, `npm test` 538/538, scan 0 hits, `test:e2e:builder` 15/15, `test:e2e:capabilities` 22/22, `test:e2e:sales-orders` 16/17, browser tests 35/36. The two failures also fail on unchanged base `cd7f096` with isolated data: `sales-orders-report` expects 409 for a Run before approval but the owner Run now installs a draft (200); `doctor-self-service` gets 400 from `/api/settings/projects/root`.
- [ ] Live check on the company test PC with the next build: the same SOP and mapping, no extra hints → plan card → 「照這個計畫建置」 → trial passes → owner Run signs in to the CRM like A5 → workbook matches the A5 report.

## 2026-12-01 Workbench acceptance follow-up

- [x] Default custom MCP workspace assignment and verify connection test cleanup with a lingering fixture.
- [x] Show helper changes in chat and carry pending edits into follow-up turns. Cover staged file creation, editing, deletion, review and apply.
- [x] Cover repeat CSV and vCard downloads and Office file selection and upload with synthetic fixtures.
- [x] Isolated Windows verification passed lint (850 files), typecheck, scan (1,699 files, zero hits), MCP (six segments), helper runs (16/16), helper installers (8/8), and the acceptance tests (3/3). Unit and contract tests passed 492/495. The three Workflow failures and the main Chromium Workflow checkpoint timeout also reproduced on unchanged main.
- [ ] Recheck on the installed build on the PC that reported the issue.

## 2026-12-01 Optional Gateway access keys

- [x] Use the built-in gateway through loopback without a client key in both modes. Require the LAN key from other computers, and preserve upstream token handling.
- [x] Apply the authentication change to existing built-in gateways. Update setup, handoff and Settings to accept an empty external gateway key and prompt when a keyless test returns 401.
- [x] Cover keyless model calls, LAN authentication, local upgrades, mode switches, keyless handoffs, Settings persistence and the 401 prompt. [Decision](DECISIONS.md#2026-12-01-require-a-client-key-only-for-built-in-lan-sharing)
- [x] Verify with isolated data. Gateway contracts passed 55/55, including 35 Python cases. Gateway Settings contracts passed 11/11 and Gateway browser tests passed 3/3. The pinned runtime passed keyless loopback requests, LAN authentication and the synthetic upstream completion.
## 2026-12-01 Standalone plugin SDK in the OEP-plugin repository (branch `t3/standalone-plugin-sdk`)

[Decision record](DECISIONS.md#2026-12-01-oep-plugin-is-the-plugin-authoring-home-owner-decision)

- [x] OEP-plugin: `@oep/plugin-sdk` 0.1.0 (types, JSON Schema, validate/pack CLI, RPC list, Python fake host), `templates/hello` and `templates/knowledge`, the developer Skill, docs (zh-TW first), `plugins/` placeholder, Windows CI. Local commits only; the owner reviews and pushes.
- [x] OEP: `tests/contract/plugin-sdk.test.ts` with fixtures in `tests/fixtures/plugin-sdk/`; `package.ts` exports its enum lists.
- [ ] Push OEP-plugin and confirm the first GitHub Actions run on windows-latest.
- [ ] Install both packed templates in a disposable OEP profile (hello: run and mailbox; knowledge: draft, proposal, review approval).
- [ ] Later: decide whether `templates/oep-plugin-hello`, `skills/oep-plugin-developer` and the OEP authoring guide in this repository point to OEP-plugin or are removed; decide when BI Knowledge moves.

## 2026-12-02 Desktop gateway choice and custom MCP follow-up

- [x] Restore the interactive gateway choice, log dialog failures, and offer a native fallback. Exercise the setup launch flags and fallback with a synthetic upgrade fixture.
- [x] Retry initial local MCP connections with backoff and refresh the card after a manual test. Exercise a cold launch and a successful test following a broker failure in the existing MCP suite.
- [x] Lint checked 866 files, typecheck passed, scan found zero hits in 1,716 files, desktop contracts passed 46/46, and the focused installer and Gateway contracts passed 40/40.
- [ ] `npm test` passed 525/530 in the short isolated profile. The two other failing cases passed individually. The three Workflow failures also reproduced on unchanged main.

## 2026-12-02 Reduce external helper chat overhead

- [x] Reuse Codex and Claude Code sessions, sync working files and pending edits incrementally, and stream CLI replies.
- [x] Show a timing breakdown in 「進階」 and log durations without conversation or project content.
- [x] Exercise native session IDs, project additions, edits and deletions, pending draft continuation, historical downloads, streaming, and timing with fake CLIs.
- [x] Compare the fake CLI under native launch and OEP chat on a synthetic project. [Benchmark](reviews/EXTERNAL_HELPER_TURN_BENCHMARK.md)
- [x] Lint checked 887 files, typecheck passed, and scan found zero matches in 1,741 files. The execution segment of `test:e2e:external-helpers` passed 18/18. The installer segment passed 8/8 with the Windows PowerShell module path set.
- [ ] The default-concurrency `npm test` run passed 552 cases, skipped one, and failed the Skill projection process-count assertion after a Windows probe retried. The isolated rerun passed all 12 cases covering Skill projection, helper sign-in, maintenance and localization.
- [ ] Measure native and OEP cold and resumed turns with the owner's real CLIs on the reported computer.
## 2026-12-02 Web search and reading on company networks (branch `t3/windows-system-proxy-support`)

[Decision record](DECISIONS.md#2026-12-02-web-search-and-reading-on-company-networks-engine-fallback-attributable-failures-and-the-system-proxy)

- [x] Search falls back on empty pages, timeouts and HTTP errors within 10 s, with an interval per engine. An engine that keeps failing goes behind the fallback engine for 6 hours, and the result says so.
- [x] The service log has one `web-search-attempt` line per engine attempt: engine, outcome, status, Edge error and duration, without the query.
- [x] Per turn: at most two searches at once, each identical query searched once, and no repeat after a failed search. The model is told to answer from its own knowledge.
- [x] Reader: when the browser read fails, the static text is kept with a JavaScript notice. Pages without static text report `web-read-script-required`.
- [x] Search resolves engine names with Windows DNS through OEP's policy proxy, which refuses loopback addresses and every name except the engine's.
- [x] Web access follows the Windows system proxy (Internet Options, PAC/WPAD, Edge policy), with Negotiate/NTLM through SSPI. Failures are named `proxy-unreachable`, `proxy-auth`, `proxy-blocked`, `proxy-upstream` and `dns`.
- [ ] Live search and browser reading check on the target network. Verify the Exa-first order below and matching attempt records in `service.log`.

## 2026-12-02 OpenCode Exa search and Edge fallback

- [x] Use the pinned OpenCode provider's hosted Exa tool through OEP, followed by DuckDuckGo, Bing, enabled SearXNG and the configured Gateway tool within the shared search budget.
- [x] Persist Exa cooldown and show the order and source status in both settings locales. Save and remove the optional named key in Windows Credential Manager.
- [x] Exercise the synthetic Exa transport, quota and failure cooldown, and Edge fallback. Check that the model cannot follow an Exa result to a loopback address.
- [x] Run Windows gates with isolated test data. Lint checked 895 files, typecheck passed, the tree scan found zero hits across 1,750 files, and `npm test` passed 570 tests with one skip. The focused web and localization contracts passed 29 tests. Web tools and SearXNG end-to-end passed 16 and 4 tests respectively.
- [ ] Verify keyless Exa connectivity from the target network after rollout.
- [ ] Live check behind a real company proxy (PAC with NTLM or Kerberos), when such a network is available.

## 2026-12-02 Messages sent while a turn runs (branch `t3/route-running-chat-messages`)

[Decision record](DECISIONS.md#2026-12-02-route-messages-sent-while-a-turn-runs-merge-or-fork-a-turn-pool-and-a-project-write-lock-owner-approved-design)

- [x] Automatic routing: short continuations, files, quotes and answers merge without a model call; otherwise one fast check (1.2 s) decides; late, failed or unsure checks fork.
- [x] Merge into the running turn at its next model step (relay injection with a timeline marker); late merges and external helper merges run next in the same conversation and helper session.
- [x] Fork into a new conversation of the same assistant, project and model, running at the same time, with a link both ways and the session list updated.
- [x] One-click corrections between 插入目前工作, 排在後面 and 另開對話; a send menu for an explicit choice (default automatic); Tab queues, Alt+↑ takes back, Esc stops.
- [x] Waiting messages listed above the composer with edit and remove until the model reads them; each queued message runs as its own turn.
- [x] Turn pool (default 3, setting 1–8) replaces the single model seat, with 「排隊中」 states; per-project write lock for helper turns and terminal commands; route log without content.
- [x] Compared Codex CLI/app, ChatGPT and Hermes Agent and adopted their queue, steer, edit and stop conventions (see the decision record).
- [x] Fake-model tests: routing contracts (9), unit and relay (6), external helper merge and project lock (e2e), Chromium flow in zh-TW and en at 390 px.
- Superseded by the explicit busy-input modes and adaptive gateway retry below.

## 2026-12-02 Repair busy-input routing and remove the default turn cap

[Decision record](DECISIONS.md#2026-12-02-use-explicit-busy-input-modes-and-retry-gateway-overload)

- [x] Default to steer and add a saved default, explicit interrupt, and waiting-message reorder.
- [x] Reserve forks before session creation, preserve forks that may have produced effects, and claim a live revision before posting it.
- [x] Admit follow-ups and transfer their queue atomically, reconcile interrupted admissions on startup, and preserve full inputs when queued or taken back.
- [x] Verify Windows helper stop evidence and allow other conversations to progress while the prior outcome is unknown.
- [x] Use the physical project identity for writers, and serialize builder tools for the same draft.
- [x] Allow uncapped turns by default, preserve the optional owner cap, and retry with per-model cooldowns after overload.
- [x] Exercise both version 036 upgrade to 037 and preservation of a populated 037 snapshot through upgrade and rollback in the maintenance fixture.
- [x] Verify with isolated synthetic data: lint 933 files, typecheck, contract tests 634 passed and one opt-in bundled setup test skipped, scan 1,790 files with zero hits, external helpers and install 29 passed, builder 15 passed, routing/plan/archive browser 7 passed, and upgrade/rollback 7 passed.

## 2026-12-02 Close the busy-input routing review findings

[Decision record](DECISIONS.md#2026-12-02-reconcile-interrupted-chat-work-pace-recovery-and-preserve-unsent-drafts)

- [x] Drain interrupt replacements after a restart when OpenCode confirms the original submission is absent.
- [x] Move only unstarted requests and copy later requests to an unsent draft.
- [x] Keep the interactive terminal and its child processes under the physical project writer lock.
- [x] Release definitively refused steers, reclaim the latest revision on retry and increase admissions progressively after overload.
- [x] Preserve validated assistant text on interrupt and validate tool calls before forwarding them.
- [x] Recover queued-message drafts after reload, preserve typing during recall, and guard queue edits and IME shortcuts.
- [x] Verify on isolated Windows fixtures. Lint checked 934 files and typecheck passed. The source scan found zero hits in 1,791 files. The full suite passed 643 tests and the focused routing, relay and Gateway suite passed 121, each with the same opt-in bundled desktop sign-in case skipped. Chromium passed 12 tests across routing, plan, archive and the interactive terminal. External helpers and their installers passed 29, release installation passed 1, builder passed 15, and upgrade and rollback passed 7.

## 2026-12-02 Close the third round of concurrent-message routing findings

[Decision record](DECISIONS.md#2026-12-02-keep-interrupted-turns-project-writers-and-recalled-input-recoverable)

- [x] Redact trailing credential prefixes on interrupt and hold cooldown slots through body validation.
- [x] Wait for assistant terminal Jobs to empty and retain recovered live helper writers on their physical folders.
- [x] Reconcile unsent workbook turns and lost Stop receipts, then drain the interrupt replacement once.
- [x] Keep waiting helpers out of the model pool and identify the blocking Job or terminal in chat.
- [x] Reuse recalled-draft submission IDs after reload and preserve a failed follow-up for manual restoration.
- [x] Check revisions for queue mutations and send the explicit composer route for Tab and menu actions.
- [x] Reproduce all 12 targeted failures on `6b8ed843` and verify the regressions with isolated Windows data.
- [x] Pass lint (934 files), typecheck and the source scan (1,791 files, zero hits). The full suite passed 653 tests and the focused routing, relay and Gateway suites passed 124. Each skipped the opt-in bundled desktop sign-in case.
- [x] Pass Chromium routing, plan, archive and terminal (12), external helpers and installers (22 + 8), release install (1), builder (15), and upgrade and rollback (7).

## 2026-12-02 Close the fourth round of concurrent-message routing findings

[Decision record](DECISIONS.md#2026-12-02-consolidate-assistant-text-safety-project-writer-ownership-and-interrupt-recovery)

- [x] Strip transport markers before redacting whole credentials and withholding trailing prefixes. Exercise both marker positions in interrupted streams and check the common sanitizer directly.
- [x] Recover and stop the same Windows Job identities for helpers, terminals and assistant commands. Verify that a wrapper can exit with live descendants while the physical folder stays reserved.
- [x] Retry a dropped Stop request and settle a workbook submission already present in the transcript after restart. Verify one admission of the saved replacement.
- [x] Release Gateway capacity when waiting for a folder and leave the folder free while waiting for capacity. Reject malformed completion payloads before increasing cooldown admission.
- [x] Resolve an ordinary composer send against the saved server default and keep Tab and deliberate menu choices explicit. Preserve the queue and resume draining if project archival is rejected.
- [x] Pass lint (936 files), typecheck and the source scan (1,793 files, zero hits). The full suite passed 666 tests. The routing, relay and Gateway contracts passed 147. Both skipped the opt-in bundled desktop sign-in case.
- [x] Pass Chromium routing, plan, archive and terminal (12), external helpers and helper installers (22 + 8), release build and installation (1), builder (15), and upgrade and rollback (7), with isolated test data.

## 2026-12-02 Close the fifth round of concurrent-message routing findings (branch `t3/repair-turn-routing-5`)

[Decision record](DECISIONS.md#2026-12-02-confirm-steer-delivery-at-the-forward-free-unobservable-project-writers-and-keep-stop-a-way-out)

- [x] Keep the last characters of complete answers: withhold a trailing key prefix only in cut-off text, and never for the gateway URL or host.
- [x] Return a steered message to its queue when its request fails, is stopped or is cut by a restart, and confirm it only when the completion is forwarded. Edits and removals still fail once delivery is confirmed.
- [x] Free a project folder when the Job observer cannot run: consumed launch permits, a wrapper-based fallback for Stop, restart recovery, and a last-resort end of the wrapper process.
- [x] Keep a helper turn's place in the pool under an owner-set cap, and return a turn that gave up its seat to the front.
- [x] Let the owner stop an unverified helper turn that has no Job, record the helper's start time with its PID, and drain the queue behind it.
- [x] Reproduce the findings before fixing them: 31 regression cases across the five findings failed on `32fb02cc` and pass now. Further unit tests cover the new functions. The reviewer's three probes are ported into `tests/contract/assistant-text-redaction.test.ts`, `turn-routing.test.ts`, `chat-turn-routing.test.ts`, `project-writer-jobs.test.ts`, `process-identity.test.ts` and `tests/e2e/external-helpers.test.ts`.
- [x] Pass lint (939 files), typecheck, build and the source scan (1,796 files, zero hits).
- [x] Pass Chromium routing, plan and archive (1 + 1 + 5), the project-terminal e2e (5), external helpers and helper installers (24 + 8), release build and installation (1), builder (15), and upgrade and rollback (7).
- [ ] Full suite with test data outside the worktree. With the data folder inside the worktree, as this round required, the full suite passed 696 of 699 with the opt-in bundled desktop sign-in case skipped, and the routing, relay and Gateway contracts passed 188 of 190 with the same skip. The two failures need a data folder outside the repository and fail the same way on `main` (`57f939a`): the desktop build's company config path check, and the gateway repair CLI's bytecode cache check. Neither test was changed.

## 2026-12-03 Close the sixth round of concurrent-message routing findings (branch `t3/repair-turn-routing-6`)

[Decision record](DECISIONS.md#2026-12-03-stop-only-what-is-identified-keep-a-live-writers-folder-and-settle-a-steer-by-what-opencode-received)

- [x] Identify a recorded process by the creation time the operating system reports, compared exactly, and on Windows identify and end it through one process handle. Elsewhere a recorded process is reported and never signalled by PID.
- [x] Let Stop always close the turn and keep the folder reserved while its writer is alive: an identified wrapper that survives, or a Job that still has processes. The waiting status names the writer with the existing stop action.
- [x] Keep a revoked launch permit as proof until its reservation record is removed, and honour that proof at the next start.
- [x] Treat a completion the provider cut off (`length`, `content_filter`, any reason other than `stop`, `tool_calls` and `function_call`, or none) as cut-off text, in streamed and whole completions, including tool-call arguments and keys in URLs.
- [x] Reject a model stream without any choice: the request fails, the steer returns and the cooldown does not widen.
- [x] Save a delivery receipt before a completion that carries a steer is written, settle the steer by what happened to the write, and let OpenCode's transcript decide an unsettled delivery when the turn is over or OEP restarted. A steer is never sent again while its completion may have run something.
- [x] Keep the queue editor attached, focused and composing while the waiting list refreshes.
- [x] Port the reviewer's probes into regressions: `tests/contract/process-identity.test.ts`, `project-writer-jobs.test.ts`, `assistant-text-redaction.test.ts`, `turn-routing.test.ts`, `chat-turn-routing.test.ts` and `tests/e2e/turn-routing-browser.test.ts`. On the round-five source (`549572c`) the reviewer's six defect probes reproduce and the migration probe passes; on this branch the six no longer reproduce and the migration probe still passes. Five new cases in the redaction and writer-job contracts and the Chromium focus case were run against the round-five source and fail there. The other new cases import functions that did not exist then and were not run against it.
- [x] Pass lint (939 files), typecheck, build and the source scan (1,796 files, zero hits).
- [x] Pass Chromium routing, plan and archive (1 + 1 + 5), the project-terminal e2e (5), external helpers and helper installers (24 + 8), release build and installation (1), builder (15), and upgrade and rollback (7), with test data under `.phase0/` in the worktree.
- [ ] Full suite with test data outside the worktree. With the data folder inside the worktree, as this round required, the full suite passed 711 of 714 with the opt-in bundled desktop sign-in case skipped, and the routing, relay and Gateway contracts passed 198 of 200 with the same skip. The two failures are the same two as in round five and were not touched: the desktop build's company config path check (needs a data folder outside the repository) and the gateway repair CLI's bytecode cache check (fails on `main` too).

## 2026-12-03 Close the seventh round of concurrent-message routing findings (branch `t3/repair-turn-routing-7`)

[Decision record](DECISIONS.md#2026-12-03-one-rule-each-for-text-ends-unconfirmed-steers-and-folder-release)

This round simplifies. Each of the four findings is closed by one rule, and the automatic decisions that produced them are removed.

- [x] Withhold the end of a text when it is the start of a key and at least eight characters long (half of a key shorter than sixteen, never fewer than four), for every finish reason, in streamed and whole completions, in assistant text and in tool-call arguments. Remove the separate any-length rule for cut-off text, so a stopped answer keeps a last letter that only starts a key.
- [x] Record every attempt to write a completion that carries a steer. Return the steer to the queue only when no attempt can have reached OpenCode, retire it only when a completion verifiably arrived or the turn's transcript holds a tool call an attempt introduced, and otherwise leave it as 「送達未確認」 with 「複製到草稿」. Remove the text digest and the return of a steer from the transcript.
- [x] Release a project folder only on proof that its writer is gone: a revoked permit, a consumed permit with an empty Job, or a wrapper that is verifiably gone. Keep the journal and the reservation on every error, timeout and unknown, also after Stop. Write the permit before the reservation record and remove a permit without a record at start.
- [x] Reword the unconfirmed steer, the refusal to edit it and the refused stop of a project writer in English and Traditional Chinese. No key was added.
- [x] Port the reviewer's probes (`.phase0/round6-review.mjs` and `.phase0/restart-receipt-probes.test.ts` in the review worktree) into regressions in `tests/contract/assistant-text-redaction.test.ts`, `turn-routing.test.ts`, `chat-turn-routing.test.ts` and `project-writer-jobs.test.ts`. Thirteen new cases were run against the round-six source (`c1891dc`) and fail there: three for the key prefix before a tool call, five for steer delivery and five for the folder release. All pass on this branch.
- [x] Change existing tests only where the rule changed, each with its reason in the decision record: a twelve-character key prefix at the end of a complete answer is now withheld, one to three characters of a key at the end of cut-off text now stay, Stop no longer frees a writer that cannot be identified or whose permit cannot be taken away, and a steer missing from the transcript stays unconfirmed instead of running as a follow-up.
- [x] Remove a race from `tests/e2e/turn-routing-browser.test.ts`: after a reload the page redraws the attachment chips, and the test used a chip it had seen a moment earlier. It failed in three of six runs on the round-six source and in three of six on this branch, and passes ten of ten after the change. The redraw itself was not changed.
- [x] Pass lint (939 files), typecheck, build and the source scan (1,796 files, zero hits).
- [x] Pass Chromium routing, plan and archive (1 + 1 + 5), the project-terminal e2e (5), external helpers and helper installers (24 + 8), release build and installation (1), builder (15), and upgrade and rollback (7), with test data under `.phase0/` in the worktree.
- [ ] Full suite with test data outside the worktree. With the data folder inside the worktree, as this round required, the full suite passed 721 of 724 with the opt-in bundled desktop sign-in case skipped. The routing, relay and Gateway contracts (twelve files under `tests/contract`: redaction, routing, composer routing, writer Jobs, process identity and the Gateway files) passed 194 of 196 with the same skip. The two failures are the same two as in rounds five and six and were not touched: the desktop build's company config path check (needs a data folder outside the repository) and the gateway repair CLI's bytecode cache check (fails on `main` too).
- [ ] Not run in this round: the installed-application walk-through and a live run against a real Gateway. Every check above uses synthetic models and isolated data.

## 2026-12-03 Fix the 1.0.41 field findings in routing, the terminal and the chat page (branch `t3/fix-1041-field-routing`)

[Decision record](DECISIONS.md#2026-12-03-field-fixes-for-1041-unconfirmed-turns-end-a-new-conversation-receives-its-message-and-a-terminal-writes-only-while-it-runs-something)

Found by the owner while accepting 1.0.41 on a company PC. The installer and Sales notes findings of the same acceptance are fixed on another branch.

- [x] P5: end a turn whose submission never reached OpenCode. The connection reports a submission that never left OEP, the watcher accepts a submission as not received after three idle observations in a row without a restart, the turn says when OpenCode cannot be reached, and the owner's Stop always closes the turn and frees its seat. A message that was not sent is shown as 「未送出」 with 「還原到草稿」.
- [x] P5: record a turn's own model requests as its request range, and the time of a failed submission as the `submit` phase.
- [x] P4: send a message typed or sent while a new conversation is being created to that conversation.
- [x] P6: hold a project folder for an interactive terminal only while its Job runs a program, with input waiting visibly while another writer holds the folder. Stop and restart recovery keep working through the Job's record.
- [x] Give the top bar's link button (stop or open a blocking writer) the top bar's colours; it was white on white in the light theme.
- [x] P9: draw the 「進階」 timing line of Gateway turns and the helper timing breakdown again.
- [x] Regression tests: `tests/contract/opencode-delivery.test.ts` (a real checked connection: sent or not sent), `chat-turn-routing.test.ts` (a submission lost in an outage ends as not sent without a restart and frees its seat; Stop closes a turn being checked, with and without OpenCode's confirmation), `composer-routing.test.ts` (send, type and failure during a delayed creation; first message with no conversation), `project-terminal.test.ts` (real Windows processes: idle shell, `ping -n 3` ending by itself, a background child, Ctrl+C, input held behind another writer, a program starting during another writer's work, a restarted writer registry, close), `chat-timing-render.test.ts`, and in Chromium `turn-routing-browser.test.ts` (timing line in both languages, top bar button contrast in both themes, Enter during a delayed creation) and `project-terminal.test.ts` (a second terminal opens next to an idle one; its input waits behind a running program and Stop frees it).
- [ ] Owner's check on the company PC with 1.0.42: repeat P4 (Enter right after 「新對話」), P5 (stop OpenCode's network path or wait for a failed submission, then Stop), P6 (open a terminal, run `ping`, let the assistant write a file after it ended) and look at the 「進階」 line and the header button in the light theme.
- [x] Gates on Windows with synthetic data (data folder `C:\oep-td-fable1`): lint 941 files, typecheck, build, source scan 1,798 files with zero hits. `npm test` 737 passed, 0 failed, and the opt-in bundled desktop sign-in case skipped. The routing, relay and Gateway contracts 237 passed with the same skip. Chromium routing, plan and archive (1 + 1 + 5), the project-terminal e2e (5), external helpers and helper installers (24 + 8), release build and installation (1), and upgrade and rollback (7) against a fresh `dist/OEP-0.0.0-windows-x64-desktop.zip`.
- [x] Builder (15) passes with its data folder inside the worktree (`.phase0/td`). With the data folder at the root of `C:` 11 of its 15 cases fail with 「這台電腦目前無法建立隔離環境」: the Python sandbox cannot be set up there. This is the data location, not the product; the same commit passes all 15 from `.phase0/td`.

## 2026-12-03 Fix the review findings on the 1.0.41 field fixes (branch `t3/fix-1041-field-routing-2`)

[Decision record](DECISIONS.md#2026-12-03-review-of-the-1041-field-fixes-the-shell-before-the-baseline-no-text-lost-on-a-switch-or-a-stop-and-one-restore)

An independent review of the branch above found ten problems. F1 blocked the release.

- [x] F1: pass terminal input on only once the shell is in a report of its Job. The worker names the shell, input waits in order, and the baseline is fixed afterwards. A line typed before the prompt no longer leaves the folder taken.
- [x] F2: opening another conversation while a new one is being created keeps every draft. The page stays where the owner went, and the text typed for the new conversation waits there as its draft, with a note.
- [x] F3: the owner's Stop of an unconfirmed turn keeps the message. It is marked 「未送出」 with 「還原到草稿」 at once when OpenCode answers idle without it, or in the background after three readings without it, also after a restart.
- [x] F4: a terminal that ends leaves the release of its folder to its Job.
- [x] F5: a terminal gives its folder back after 2.5 s of quiet instead of 1 s.
- [x] F6: the waiting status names the programs that hold the folder, by file name, and 「停止這些程式」 ends only those processes of OEP's own Job.
- [x] F7: a message is restored to the draft once, and not when it arrived after all (`turn-already-sent`, `turn-already-restored`).
- [x] F8: a late Stop's interrupt cannot hit a turn that started meanwhile.
- [x] F9: the comment on `modelRequestRange` says what the field is.
- [x] F10: a slash command typed while a conversation is being created waits and runs in the new conversation.
- [x] Regression tests: `tests/contract/project-terminal.test.ts` (real Windows processes: input before the prompt, a program that starts two seconds after Enter, a background program named and ended alone, a process outside the Job left alone, a terminal that ends while its Job reports processes), `chat-turn-routing.test.ts` (Stop during an outage and after it, a message that did arrive, one restore, a late arrival, a slow late interrupt), `composer-routing.test.ts` (a switch during a creation with and without a held message, a failed creation, held and immediate slash commands), and in Chromium `turn-routing-browser.test.ts` (the switch, a held command, the restored row) and `project-terminal.test.ts` (a waiting terminal names the program and stops only that).
- [ ] Owner's check on the company PC with the next build: send a command from the chat into a new terminal and let the assistant write a file after it ended; start a build that leaves a daemon and use 「停止這些程式」; click another conversation right after 「新對話」; Stop a turn during an outage and restore its message.
- [x] Gates on Windows with synthetic data (data folder `.phase0/td` inside the worktree), at `93ec63e`: lint 941 files, typecheck, build, source scan 1,798 files with zero hits. `npm test` 746 of 749 passed, 1 skipped (the opt-in bundled desktop sign-in case) and 2 failed. Both failures are the known ones of a data folder inside the worktree: desktop-installer "company config paths" and llm-gateway-python "repair CLI bytecode". The routing, relay and Gateway contracts with the terminal and writer contracts 238 of 240 passed, with the same skip and the same bytecode failure. Chromium routing, plan and archive (1 + 1 + 5), the project-terminal e2e (5), external helpers and helper installers (24 + 8), builder (15), release build and installation (1), and upgrade and rollback (7) against a fresh `dist/OEP-0.0.0-windows-x64.zip`.
- [ ] Not run in this round: the installed-application walk-through, a live run against a real Gateway and real OpenCode outage, the desktop ZIP (`build:desktop`), and Git Bash and Command Prompt terminals with real processes (the real-process tests use PowerShell).

## 2026-12-03 Fix the 1.0.42 field findings: Stop while OpenCode hangs, terminal command results, stopped programs and the kept-draft note (branch `t3/fix-1042-field`)

[Decision record](DECISIONS.md#2026-12-03-field-fixes-for-1042-stop-is-bounded-while-opencode-hangs-a-terminal-command-says-how-it-ended-and-stopped-programs-free-the-folder-at-once)

Found by the owner while accepting 1.0.42 on a company PC. The installer and Sales notes findings of the same acceptance are fixed on another branch.

- [x] P5: the owner's Stop of a running turn closes it within four seconds while OpenCode accepts requests and never answers. The seat is released, queued messages run, and the late Stop keeps asking in the background. A Stop during a submission keeps the message (「未送出」 with 「還原到草稿」).
- [x] P6: a command in the project folder reports how it ended. A time limit is no longer reported as `terminal-stopped`, a command OEP ended returns its output with a note that files may have changed, other failures are told and logged by their real code (`terminal-failed`, no message text), and a Python run keeps its result once its project changes are written.
- [x] P6: a writer holds the folder by being one of its owners, not the first (`ProjectLocks.holds`).
- [x] P6 timing: 「停止這些程式」 ends the programs through the terminal's own wrapper and frees the folder once a second report confirms that none is left. The release check runs ten times a second. The 2.5 s quiet time after a natural end or Ctrl+C is unchanged.
- [x] UI: the note that typed text was kept as another conversation's draft is taken away at the next switch or send.
- [x] Regression tests: `tests/contract/chat-turn-routing.test.ts` (a hanging OpenCode double: Stop of a running turn, and Stop during a submission), `opencode-delivery.test.ts` (a real server that accepts connections and never answers: requests end with their signal), `project-terminal.test.ts` (real Windows processes: two terminals on one project, Ctrl+C in the second, seven assistant commands, one of them at its time limit, 「停止這些程式」 within three seconds), `project-writer-jobs.test.ts` (ownership by membership, a stopped command's result), `agent-terminal.test.ts` (timeout and stop results, the log line), `composer-routing.test.ts` and in Chromium `turn-routing-browser.test.ts` (the note).
- [x] P6 root cause in the field: found in the acceptance of 1.0.43. Every command started Windows PowerShell twice and compiled C# each time, 8 to 12 s on the company PC, so a 10 s limit ended commands before they ran. Fixed on `t3/fix-1043-terminal` (see the 1.0.43 section below). Earlier note: not reproduced. With two real PowerShell terminals and Ctrl+C in the second, all 22 commands of two exploratory runs succeeded. The most likely cause is the time limit reported as "stopped"; the new log line and code will name the cause if it returns.
- [ ] Owner's check on the company PC with the next build: suspend OpenCode during a long turn and press 「停止處理」 (the turn closes within about five seconds); repeat the Ctrl+C round in a second terminal and let the assistant write files; use 「停止這些程式」; switch conversations after the kept-draft note appears.
- [x] Gates on Windows with synthetic data (data folder `.phase0/td` inside the worktree): lint 946 files, typecheck, build, source scan 1,803 files with zero hits. `npm test` 779 of 781 passed, 1 skipped (the opt-in bundled desktop sign-in case) and 1 failed: the known llm-gateway-python "repair CLI bytecode" case. The desktop-installer "company config paths" case passed in this run. The routing, relay and Gateway contracts with the terminal and writer contracts (19 files) 249 of 251 passed, with the same skip and the same failure. Chromium routing, plan and archive (1 + 1 + 5), the project-terminal e2e (5), external helpers and helper installers (24 + 8), builder (15), release build and installation (1), and upgrade and rollback (7) against a fresh `dist/OEP-0.0.0-windows-x64.zip`.
- [x] Installation and upgrade ran with `OEP_TEST_ISOLATED_INSTALL=1`: the installed OEP 1.0.42 was running on the test machine, and without that switch both stop at the "running OEP or OpenCode" guard (0 of 1 and 2 of 3). The installed OEP was not touched.
- [ ] Not run in this round: the installed-application walk-through, a real OpenCode process suspended under a real Gateway, the desktop ZIP (`build:desktop`), and Git Bash and Command Prompt terminals with real processes (the real-process tests use PowerShell).

## 2026-12-03 Fix the review findings on the 1.0.42 field fixes (branch `t3/fix-1042-field`)

[Decision record](DECISIONS.md#2026-12-03-review-of-the-1042-field-fixes-output-must-be-quiet-before-a-stopped-terminal-gives-its-folder-back-and-a-late-stop-asks-at-once)

An independent review of the branch at `5294b9b` found nothing that blocks the release and five smaller problems.

- [x] After 「停止這些程式」 the folder is given back only when a second report shows no program and the terminal has printed nothing for the settle time. A shell that keeps printing keeps the folder.
- [x] A late Stop sends one interrupt the moment it starts and registers it, so the old turn is stopped before the message queued behind it is submitted.
- [x] A request to end programs that is longer than 4,096 characters is left by the wrapper and sent the PowerShell way by the adapter.
- [x] The time limit in the two tests of a command that hangs after writing is 15 s instead of 5 s.
- [x] The comment on `stopPrograms` names `releaseStopped`.
- [x] Regression tests: `project-terminal.test.ts` (real Windows processes: a shell that keeps printing after its program was ended keeps the folder; an oversized request file is left in place), `project-writer-jobs.test.ts` (the request file: taken, not taken, too long), `chat-turn-routing.test.ts` (a slow but alive OpenCode: Stop during the submission with a queued message sends exactly one interrupt before the queued message is submitted; the test fails without the fix).
- [ ] Known limit: a loop that sleeps without printing between two runs of a program is not told from an idle shell (see the decision record).
- [x] Gates on Windows with synthetic data (data folder `.phase0/td` inside the worktree): lint 946 files, typecheck, build, source scan 1,803 files with zero hits. `npm test` 782 of 784 passed, 1 skipped (the opt-in bundled desktop sign-in case) and 1 failed: the known llm-gateway-python "repair CLI bytecode" case. The routing, relay and Gateway contracts with the terminal and writer contracts (19 files) 252 of 254 passed, with the same skip and the same failure. Chromium routing, plan and archive (1 + 1 + 5), the project-terminal e2e (5), external helpers and helper installers (24 + 8), builder (15), release build and installation (1), and upgrade and rollback (7) against a fresh `dist/OEP-0.0.0-windows-x64.zip`. Installation and upgrade ran with `OEP_TEST_ISOLATED_INSTALL=1` because the installed OEP 1.0.42 was running on the test machine.
- [ ] Not run in this round: the same as in the section above.

## 2026-12-03 Resolve the 1.0.42 installer and Sales review findings

[Decision record](DECISIONS.md#2026-12-03-bound-automatic-gateway-recovery-and-address-the-installer-review)

- [x] Verify that a catalog listing a rejected alias alongside a healthy alias triggers one refresh and six completion probes over a simulated minute.
- [x] Verify that the watcher uses one quick status per scheduled check, backs off in stopped and sign-in states, and wakes on an explicit sign-in request.
- [x] Recover literal Sales values through whitespace and line wrapping while preserving explicit uncertainty and keeping project timelines separate from the meeting date.
- [x] Require matching built-in process ownership and port before adopting a Gateway on the first launch.
- [x] Resolve the native Windows ticket utility and verify that PowerShell blocks HTTP downgrades and redirects away from the configured host.
- [x] Explain the wizard's Install action in both languages, describe local-only firewall behavior accurately, and align staging progress with inventory and publication.
- [ ] Verify the new setup and Gateway behavior on the company PC using the next release.

## 2026-12-03 Fix the 1.0.43 field findings in the terminal: the per-command compile, the time limit, the stop for a printing loop, cmd.exe quoting and a misleading read error (branch `t3/fix-1043-terminal`)

[Decision record](DECISIONS.md#2026-12-03-field-fixes-for-1043-one-helper-program-instead-of-a-compile-per-command-a-time-limit-that-is-the-commands-own-a-stop-for-the-shells-own-command-and-cmdexe-quoting)

Found by the owner while accepting 1.0.43 on a company PC. The installer and Gateway findings of the same acceptance are fixed on another branch.

- [x] P6 root cause: every Job operation started Windows PowerShell and compiled C# with Add-Type, twice per command (8 to 12 s on the company PC). The native code is compiled once into `oep-job-helper.exe` in the data folder (`job-helper\<key>\`), named by the SHA-256 of its sources, in a folder only the owner, SYSTEM and Administrators can write, and used only when its bytes match its record. Commands, terminals, external helpers and the Job checks start it directly. The PowerShell wrappers remain as the other way.
- [x] Measured on the development machine: the Job check 1,281 ms before and 32 ms after; the wrapper of a command 1,360 ms before and 55 ms after; per command about 2.7 s before and 0.09 s after.
- [x] The time limit of a command runs from the moment the wrapper starts the program, not from the start of the wrapper.
- [x] Release after a command ended, measured with a real terminal and a waiting assistant command: the result came 5.3 to 5.8 s after a natural end or Ctrl+C before and 2.6 to 2.9 s now; after 「停止這些程式」 3.5 s before and 0.9 s now. The 2.5 s quiet time and the second report are unchanged.
- [x] A terminal whose shell itself keeps the folder (a loop that prints) shows 「等待終端機中的指令結束」 and offers 「停止終端機中的指令」, which sends Ctrl+C and keeps the terminal. A shell that goes on printing is stopped with its terminal, as before.
- [x] cmd.exe as the program: switches as written, the command after `/s /c` in one pair of quotes; words with spaces, quotes or `&` stay one argument.
- [x] `project-folder-invalid`: the assistant's read of a project file that another program rewrites at that moment, or of a file that is not there, was reported under that code. The read tries again and answers `project-file-busy` or `file-not-found`; the reason is logged without a path.
- [x] The helper cache is left out of data backups and snapshots.
- [x] Regression tests: `windows-job-helper.test.ts` (built once, the folder's rules, a tampered program and a foreign record are built again, a command under one second, the PowerShell way gives the same result), `agent-terminal.test.ts` (cmd.exe with spaces, quotes, `&`, operators and a redirection; the time limit follows the start of the command), `project-terminal.test.ts` (real Windows processes: a loop that prints is interrupted and the terminal stays; a loop that ignores Ctrl+C keeps the folder until the terminal is stopped), `project-file-read.test.ts` (retry, busy, not found, next to a process that rewrites the file), `tests/e2e/project-terminal.test.ts` (Chromium: the status and the button of a printing loop, and the held input after the stop).
- [ ] Owner's check on the company PC with the next build: let the assistant run ten commands with a 10 s limit next to two terminals (none should time out; the log has no `OEP job helper is not used` line); time the wait behind `ping` after a natural end, Ctrl+C and 「停止這些程式」 (about three seconds, about one after the stop); run a loop that prints and use 「停止終端機中的指令」; let the assistant run `cmd /c` with a quoted argument.
- [ ] Known limits: see the decision record (a machine where the program cannot be built keeps the PowerShell cost; the program is not signed; Ctrl+C is sent once).
- [x] Gates on Windows with synthetic data (data folder `.phase0/td` inside the worktree): lint 958 files, typecheck, build, source scan 1,815 files with zero hits. `npm test` 815 of 817 passed, 1 skipped (the opt-in bundled desktop sign-in case) and 1 failed: the known llm-gateway-python "repair CLI bytecode" case, recorded earlier as a failure of the long data path inside the worktree; it was not run again with a short path in this round. The terminal, writer and routing contracts 150 of 150. Project terminal e2e 5 of 5 and the Chromium routing test 1 of 1. External helpers 24 of 24 and helper install 8 of 8. Builder 15 of 15. With a fresh `OEP-0.0.0-windows-x64.zip` built from this branch: install 1 of 1, backup and restore 1 of 1, upgrade and rollback 7 of 7.
- [x] Installation, backup and upgrade ran with `OEP_TEST_ISOLATED_INSTALL=1`, because an installed OEP was running on the test machine. The installed OEP and its data were not touched.
- [ ] Not run in this round: the installed-application walk-through, the company PC, the desktop ZIP (`build:desktop`) and the desktop e2e, Git Bash and Command Prompt terminals with real processes (the real-process tests use PowerShell), and a machine where the helper program cannot be built (the PowerShell way is covered by a contract test and by the earlier releases).

## 2026-12-03 Fix the review findings on the 1.0.43 terminal fixes (branch `t3/fix-1043-terminal`)

[Decision record](DECISIONS.md#2026-12-03-review-of-the-1043-terminal-fixes-the-helper-cache-is-checked-to-be-private-a-program-that-did-not-answer-falls-back-and-the-refusals-reach-a-cmd-c-line)

An independent review of the branch at `ba5638c` found nothing that blocks the release, one problem of the second rank and five smaller ones.

- [x] P2: the Job helper cache is checked to be private. The owner and the rules are replaced as a whole and read back for the folder, everything in it and the program; a junction at the cache folder or at a build is refused; a folder that is found exposed twice is renamed aside inside the data folder and a new one is built; the program's bytes are compared before every start. The decision record of the first round is corrected.
- [x] Found while rerunning the gates: a check that could not run set the shared cache aside under the other test processes. A folder is now set aside only on a confirmed finding; when the check cannot run, the program is not used.
- [x] Also found while rerunning the gates: the helper is prepared when the adapter starts, not in every writer registry (fewer PowerShell starts in the parallel test run), and the new loop step of the terminal e2e waits for the folder to be free before it types (it failed in about two of three runs).
- [x] P3: the helper test calls `whoami.exe` and Windows PowerShell by their System32 paths.
- [x] P3: a Job question the helper program did not answer (ended by Windows or antivirus, an exit code it never returns, not started) is asked through PowerShell and the program is given up for the process. Exit code 1 and a time limit stay "cannot tell".
- [x] P3: a hung build is waited for once; later callers use PowerShell at once until it settles, and a failed build is not tried again in the process.
- [x] P3: a project file Windows denies is `project-file-denied` (new, both languages). A denial is tried again only when the file changed just before.
- [x] P3, there before this branch: the elevation and `-EncodedCommand` refusals also look at the programs a `cmd /c` or `cmd /k` line starts.
- [x] Regression tests: `windows-job-helper-private.test.ts` (a folder that existed with a rule for `BUILTIN\Users`, such a rule on the program, a junction at the cache folder and at a build, a check that cannot run), `windows-job-helper.test.ts` (one wait for a hung build, one attempt for a failed one, changed bytes are not started), `project-writer-jobs.test.ts` (NTSTATUS and other exit codes fall back, exit code 1 does not), `project-file-read.test.ts` (denied and unchanged, denied and replaced), `agent-terminal.test.ts` (fourteen refused `cmd /c` lines and nine that stay allowed).
- [ ] Not run: a cache folder owned by another account. Giving a folder away needs elevation and the tests run without it; the test reports that it skipped this part.
- [x] Gates on Windows with synthetic data (data folder `.phase0/td` inside the worktree), on the final code: lint 959 files, typecheck, build, source scan 1,816 files with zero hits. The terminal, writer and routing contracts 155 of 155. Project terminal e2e 5 of 5 and the Chromium routing test 1 of 1. External helpers 24 of 24 and helper install 8 of 8. Builder 15 of 15. With a fresh `OEP-0.0.0-windows-x64.zip` built from this branch: install 1 of 1, backup and restore 1 of 1, upgrade and rollback 7 of 7, with `OEP_TEST_ISOLATED_INSTALL=1` because an installed OEP was running; it was not touched.
- [x] `npm test` (822 cases, run in parallel), three runs on the final code: 820, 820 and 818 passed, with 1 skipped each time (the opt-in bundled desktop sign-in case). The known llm-gateway-python "repair CLI bytecode" case failed in all three. The third run also failed the two cases of `local-api.test.ts` that start the whole adapter; that file took 91 s there, takes 24 s alone and passed alone twice.
- [ ] `npm test` is not stable in parallel on this machine while other work runs on it. Across the runs of this round, one or two timing cases failed in some runs and changed from run to run; each passes alone: `opencode-delivery` (a request that is given up), `plugins` (developer packaging), `chat-turn-routing` (an interrupt that retries a Stop), `local-api`. Whether the base commit behaves the same under that load was not measured. Two failures were this branch's own and are fixed above: the cache set aside by a check that could not run, and the helper timing test.
- [ ] Not run in this round: the same as in the section above.

## 1.0.46 release (2026-12-04)

- [x] Built from main `ae25f74` with no-unsigned-helpers, hotfix-signin-redirect, workflow-availability-guidance, workflow-round-conclusions and keyboard zoom. Gates: lint, typecheck, build and scan pass (0 hits); Python gateway suite OK; test:llm-gateway 79/80 (1 skipped); desktop 70/70; contracts 829/830 (1 skipped); upgrade-rollback 7/7; install 1/1. The release has no OEP-built executables (128 binaries, all on the allowlist).
- [x] Public setup published to the share; company setup in the internal ops folder.
- [ ] Colleague field check: no Symantec SONAR/Heur events, gateway shows 已驗證, and `klist` lists the identity provider's HTTP ticket.
- [ ] Try keyboard zoom (Ctrl+=, Ctrl+-, Ctrl+0, number pad) in the installed window.
- [ ] Owner check: SDE weekly form opens from chat. A Workflow revision shows a conclusion for each round.

## 2026-12-04 Bundle the OEP help knowledge base

[Decision record](DECISIONS.md#2026-12-04-bundle-bilingual-oep-help-and-expose-read-only-health-to-assistants)

- [x] Publish 12 public bilingual topics with usage, design and troubleshooting sections and exact localized UI paths.
- [x] Build a deterministic release help index and a separate installer-only company edition. Exercise the merge with synthetic fixtures.
- [x] Grant help search, topic read and redacted live status to Gateway assistants and configure the run-scoped help MCP for Claude Code, Codex and Cursor.
- [x] Cover drift, all eight question types in both languages, status redaction, edition separation, the three helper configurations and a synthetic Chromium Gateway turn.
- [ ] Add real organization content outside this repository and validate the signed-in providers on the field machine.

## 2026-12-05 Cover the OEP GUI and route product questions to help

[Decision record](DECISIONS.md#2026-12-05-use-bundled-help-first-for-oep-ui-questions)

- [x] Add 19 bilingual help topics and map all 76 unique GUI anchors across 83 layout rows to public help. Document the optional Atlas shortcut under Settings → Integrations.
- [x] Use localized UI labels to surface relevant help across Gateway assistants and helper turns. Report the search scope when no topic answers the question.
- [x] Add a contract for GUI coverage and replay the Integrations question in both languages. Exercise the Atlas answer in the existing Chromium help test.

## 2026-12-04 Fix the 1.0.44 field findings in chat and delegation (branch `t3/fix-1044-chat-delegation`)

[Decision record](DECISIONS.md#2026-12-04-field-fixes-for-1044-a-helper-says-why-it-failed-a-message-survives-a-reset-a-result-is-told-once-and-only-real-paths-are-masked) · [Proposal for multi-provider orchestration](design/PROPOSAL_MULTI_PROVIDER_ORCHESTRATION.md)

- [x] Short turns: the prompt of a plain turn is the same in 1.0.43 and 1.0.44 (5,139 and 5,129 estimated tokens). The growth in the field came from the conversation: every earlier turn repeated its standing context in the history, and every turn repeated the six latest delegation results. The standing context is sent once per request, and a delegation result once per conversation. First request 4,952 estimated tokens; sixth plain turn 5,067 (history 115 for five turns, 865 before).
- [x] Prompt budget test: `npm run test:e2e:prompt-budget` holds a plain turn to the 1.0.43 figures plus 5 % and fails when an earlier turn repeats its standing context.
- [ ] The 9.8 s first turn was not reproduced (first turn 0.63 s, later turns 0.48 s here). Candidates are the start-up work 1.0.44 added beside the first turn (the Gateway observed every 2 s for 90 s, one PowerShell check of the Job helper cache); both belong to the start-up branch. Needed from the company PC: the `timing` object of the slow turn in `web-turns.jsonl`.
- [x] Connection reset: the workbench listener closed idle connections after 6 s (Node's default) and answered a request sent at that moment with a reset (5 of 12 in a measurement). It now keeps them for ten minutes (12 of 12). The page sends a message again with the same ID when its send got no readable answer; the server answers a repeated ID with the turn it has.
- [x] Delegation summary: only real local paths are masked (drive letter, UNC, user profile, home-relative in prose). Arithmetic, code, routes, Unix system paths and public URLs stay; a credential is masked as its value, not as the rest of its line. The tool cards use the same path rule.
- [x] Helper failures: the reason (arguments, quota, sign-in, rate limit, network, model error) and the CLI's own sanitized words reach the turn, the delegation card and the orchestrator, in both languages. A failed run keeps its exit code and sanitized output tails in the run record, the state API, the delegation result and one audit line.
- [x] Helper argument check: a signed-in CLI is asked, without a model call, whether it accepts a run's arguments; Settings and Doctor show a CLI that does not. Not a gate.
- [x] Confirmed with the CLIs on the development computer (no prompt sent): Codex 0.171.0, Claude Code 2.1.330 and Cursor Agent 2026.11.22 accept OEP's arguments; Gemini CLI 0.71.1 rejects `--exclude-tools`; a Codex signed in outside OEP is "Not logged in" in the keyring store OEP selects, and a run without a usable sign-in ends with HTTP 401.
- [x] Gemini CLI 0.71.1: use per-run Policy Engine deny rules when the CLI advertises them. Older CLIs keep `--exclude-tools`. Verified argument parsing with the installed 0.71.1 and exercised the run paths with synthetic helpers. A live turn still needs a signed-in Gemini account.
- [ ] Codex and Cursor on the company PC: the cause is not known. To capture there with the next build: the failed turn's message in the chat (it now names the reason and quotes the CLI), the `external-helper-failed` lines of the turn audit log, the helper rows in Settings and the helpers area in Doctor after 「重新檢查」, `codex --version` and `cursor-agent --version`, `codex -c cli_auth_credentials_store="keyring" login status` next to `codex login status`, and whether Symantec logged a block of `oep-job-helper.exe`, `codex.exe` or `node.exe` at the time of a failed turn.
- [ ] Cursor workspace trust: the CLI has `--trust` and OEP passes nothing. Whether an untrusted run folder fails a headless run could not be checked without a signed-in Cursor.
- [x] The specialist listing is asked again after a delegation in the same turn. The delegation e2e, which had failed since 2026-12-02 and was not among the gates run, passes again.
- [x] Proposal for the multi-provider acceptance test, design only: the gaps with code references, the smallest change set, sub-agents created by the orchestrator, deterministic resource-aware routing, Skills and one brokered MCP bridge for helpers, and four phases with effort.
- [ ] Not done, recorded as rejected for now: sending a submission to OpenCode again when it provably never left OEP.
- [x] Gates on Windows with synthetic data (data folder `.phase0/d` inside the worktree): lint 969 files, typecheck, build, source scan 1,826 files with zero hits. `npm test` 852 of 854 passed, 1 skipped (the opt-in bundled desktop sign-in case) and 1 failed: the known llm-gateway-python "repair CLI bytecode" case, which fails on main in this environment too.
- [x] E2e, each run alone: external helpers 26 of 26 and helper install 8 of 8, delegation 4 of 4 (2 of 4 on the untouched 1.0.43 code), Chromium turn routing 1 of 1, project terminal 5 of 5, prompt budget 1 of 1. In one earlier run of the helper e2e next to two other e2e runs, the ordering case "under an owner cap of one" failed once; it passed alone twice and in the final run.
- [ ] Not run in this round: the browser e2e chain other than turn routing (`npm run test:e2e:browser`), so the new texts for a failed helper turn, the delegation card's reason lines, the Settings warning and the Doctor advice were not looked at in a browser; the installed application; the company PC; the installer, backup and upgrade tests (another branch's area); a real helper run with a signed-in Codex, Cursor or Gemini (no prompt was sent to any helper).

## 2026-12-04 Fix the review findings on the 1.0.44 chat and delegation fixes (branch `t3/fix-1044-chat-delegation`)

[Decision record](DECISIONS.md#2026-12-04-review-of-the-1044-chat-and-delegation-fixes-a-result-can-be-read-again-masking-is-as-strong-as-it-was-and-the-argument-check-stands-apart)

An independent review of the branch at `9a90d4f` found nothing that blocks the release, three problems of the second rank and four smaller ones.

- [x] P2: the orchestrator lost a delegation result after one turn with many tool calls. The list of earlier delegations carries the first 150 characters of each summary, and `oep_delegation_result` reads a whole result of the same conversation again. The tool is offered once the conversation has a finished delegation, so the plain-turn prompt budget is unchanged (12 tool definitions, 4,952 estimated tokens).
- [x] P2: masking was weaker than in 1.0.43. Closed, each with a test: credentials in a URL (user name, password, signed query values), the value after `Authorization` and its scheme, an API key header and a `.env` setting inside code, JSON values under a credential key, the long UNC form, names with spaces, `/Users/name`, `/root/…`, `/home/name` in tool cards, and JSON-escaped paths. Arithmetic, code, routes and URLs without credentials stay as written (the earlier tests still pass).
- [x] P2: the argument check could mark a working helper unavailable and slowed turns. A helper is ready before the check starts; the check has its own 20 s, changes nothing when it hangs or fails, and is kept per helper, version and program path.
- [x] P3: known secrets are removed from a failed run's output before it is cut.
- [x] P3: of a CLI's plain-text output only the lines that report a failure are kept or quoted.
- [x] P3: a turn an external helper ran does not count as having been given the delegation results.
- [x] P3: a message OEP already has is answered while the conversation's model is being changed; the page asks again for up to four seconds when "model changing" follows a resend.
- [ ] P3, the flaky helper e2e case "a helper that reports why it failed…": not reproduced. The likely cause is removed (every delegation ran the argument check inside its look at the helper); the case took 22.8 s before and 18.7 s in both runs of this round.
- [x] Regression tests: `local-path-redaction.test.ts` (15 cases, five new for the leaks), `external-argument-check.test.ts` (five: ready before the check, a check that hangs or fails, asked once per version and program, known secrets removed before the cut, a check that did not finish), `external-failure.test.ts` (plain-text output), `standing-context.test.ts` (which turn counts), `turn-resend.test.ts` and `chat-turn-routing.test.ts` (model change), `turn-pipeline.test.ts` (the result tool's group), and the delegation e2e (the short summary, the read tool, another conversation's ID).
- [x] Gates on Windows with synthetic data (data folder `.phase0/d` inside the worktree), on the final code: lint 970 files, typecheck, build, source scan 1,828 files with zero hits. `npm test` 864 of 866 passed, 1 skipped (the opt-in bundled desktop sign-in case) and 1 failed: the known llm-gateway-python "repair CLI bytecode" case.
- [x] E2e, each run alone and one after another: external helpers 26 of 26 and helper install 8 of 8, twice; delegation 4 of 4; Chromium turn routing 1 of 1; project terminal 5 of 5; prompt budget 1 of 1.
- [ ] Not run in this round: the same as in the section above.

## 2026-12-04 Implement phase 1 of multi-provider project orchestration

[Decision record](DECISIONS.md#2026-12-04-use-standing-specialists-for-phase-1-project-orchestration) · [Proposal](design/PROPOSAL_MULTI_PROVIDER_ORCHESTRATION.md)

- [x] Allow a gateway project orchestrator to author and record a task for a ready helper in the same project. Keep source verification and secret checks.
- [x] Run project-writing gateway and helper specialists under the existing writer lock and Stop. Apply or stage edits according to the folder setting.
- [x] Return applied project paths, staged review links, the sanitized full reply, and structured failure reasons from the existing delegation result path.
- [x] Exercise a gateway orchestrator and gateway programmer with a synthetic Claude Code CLI (`npm run test:e2e:project-orchestration`). The gateway programmer writes the converter, Claude Code adds two unittest cases, and the orchestrator runs the tests. Verify cancellation, a quota failure, and review-mode staging in the same fixture.
- [ ] Phase 2: add `oep_spawn_subagent` and run-scoped agents that the orchestrator can create.
- [ ] Phase 2: add file handoff by reference across projects.
- [ ] Phase 3: add the per-run help and Skill bridge for helpers.
- [ ] Phases 3 and 4: broker helper access to granted Workflows and knowledge bases.
- [ ] Phase 4: broker granted MCP and instrument tools for helpers, with per-run locks, a quiet time, and emergency stop for hung instrument MCP servers.

## 2026-12-04 Implement the BI Convert MVP

[Owner decisions](DECISIONS.md#2026-12-04-owner-decisions-for-the-bi-convert-mvp)

- [x] Add domain defaults and source overrides for conversion Skills and agents. Ship the built-in Skill and support folder and ZIP imports. The package has `SKILL.md` and `convert.py` at its root. `convert(kind, data, projection)` receives source bytes and a dictionary with `sections` and `assets`. Return the revised `sections` as locator and text pairs. Additional raster images can be returned as `images` records with an unused `image:N` asset ID and an `embedded` object containing MIME type and base64 data. Reference them with `bi-asset:image:N` during the run; the finished bundle uses relative files.
- [x] Reuse the isolated Python worker, approved Gateway completion and external helper work copies. Report helper availability errors in BI.
- [x] Retain originals and trial bundles with Markdown, assets and the source map. Compare and adopt a checked trial, and mark dependent drafts for extraction again.
- [x] Remove settings chat and use a domain project for extraction instructions, the active benchmark, and dashboard layout and SQL. Keep standalone candidate repair and existing backup history.
- [x] Add six generated conversion-quality fixtures to the standalone BI package build.
- [ ] Add optional originals and assets to `.oepkb`, Marketplace packages, the helper MCP broker, and finer citation anchors. Improve rich media extraction for large Office files and add native Office renditions to the comparison pane.

- [x] Windows verification passed for 49 BI/knowledge contracts, 28 migration and conversion contracts, 7 extraction tests, 6 OCR tests, and all 15 BI Chromium cases across the suite and targeted reruns. The Chromium case exercised an imported Skill with a fake Gateway model, comparison and adoption, and applying all three project files. It also checked that the synthetic legacy chat record was preserved.
- [x] All six standalone BI quality samples passed. Lint checked 968 files, typecheck passed, and the source scan had zero hits in 1,827 files. Built the Windows release and passed its isolated installation test.
- [ ] Full `npm test` reported 828 passed, five failed and one skipped out of 834. Three local reference and host grant tests were blocked by the protected checkout path. The previously recorded Gateway bytecode test failed again. The concurrent project-file test passed on an isolated rerun.
- [x] Address the release review with the [follow-up decisions](DECISIONS.md#2026-12-04-bi-convert-mvp-release-review). Exercise consent, large and partially readable documents, Gateway output, project recovery, deletion, helper stops, Markdown validation, and rich reader caching. Compare review candidates across the 1.5.0 upgrade.

## 2026-12-04 Integrate and stabilise the 1.0.46 release candidate (branch `t3/integrate-1046`)

[Decision record](DECISIONS.md#2026-12-04-integrate-1046-a-request-that-was-never-sent-is-sent-again-and-the-gates-say-which-environment-they-need)

- [x] Merge `t3/orchestration-phase1` and `t3/bi-convert-mvp` into `t3/integrate-1045`. Keep help, `oep_delegation_result` and the delegation tools on demand, keep a BI conversion run without a help MCP server, and keep every DECISIONS and TASKS entry of both sides.
- [x] Paired delegation e2e: send a session create and a Stop again when the connection's peer check ended before any request byte. Contract tests for both; reproduced with every third peer check made to miss.
- [x] Project terminal e2e: read a wrapped prompt as one line, and wait for OEP's own answer when a project folder is bound.
- [x] Find what the earlier "environment-only" failures need: the real `LOCALAPPDATA` for the sandbox worker, `TEMP` below `.phase0/tmp` for project folder fixtures, and a folder outside the checkout for local reference and host grant fixtures.
- [ ] Follow-up: the other OpenCode requests that are not sent again after a missed peer check: the conversation state reads (`message.list`, `inbox.list`, `permission.list`, `session.active` in `ChatService.state`), `session.switchModel`, the broker listing in `main.ts`, `assistantMessages`, and the Excel run's interrupt. Decide between `withReadyPeer` at each and one rule inside the checked connection (see the decision record).
- [ ] Follow-up: binding a project folder runs its process starts on the adapter's own thread (about one second, more on a busy computer). Move the plan and rule change off that thread, or to the prebuilt helper already planned for the folder rules.
- [ ] Not run in this round: the desktop ZIP and setup build (`npm run build:desktop`), the packaged desktop e2e, the live company sign-in, and every check that needs the company PC.

Gates on Windows with synthetic data, each suite alone and one after another, on `46582c3` (the commits after it change documents only). Data folders are `.phase0/r/<gate>/d` and `TEMP` is `.phase0/tmp/<gate>` inside the worktree. `LOCALAPPDATA` is the real one for suites that start the sandbox worker and a scratch folder for the gateway, desktop, install, backup and upgrade suites.

- [x] Lint 1,011 files, typecheck, build, source scan 1,887 files with zero hits.
- [x] `npm test` 909 of 913 passed, 1 skipped (the opt-in bundled desktop sign-in case) and 3 failed: the local reference follow-up, the host grant and the reference grant cases, which reject a fixture inside the checkout. Their three files pass 54 of 54 with `C:\oep-td-1046x` as the gate folder. The gateway bytecode case passed.
- [x] Gateway: `test:llm-gateway` 82 of 83 passed and 1 skipped, the Python suite 56 of 56, the gateway e2e 7 of 7.
- [x] Desktop contracts 72 of 72, the native wizard cases 10 of 10.
- [x] Release ZIP 1.0.46 built (sensitive data scan passed), isolated install 1 of 1, backup and restore 1 of 1, upgrade and rollback 7 of 7 against that ZIP.
- [x] Help: contracts with the drift check 12 of 12, `build:help`, help Chromium 1 of 1.
- [x] Prompt budget 1 of 1, delegation e2e 4 of 4 (three runs), phase 1 orchestration e2e 1 of 1, helper install 8 of 8, Chromium turn routing 1 of 1, project terminal 5 of 5.
- [x] External helpers 25 of 26: the pinned reference case rejects a fixture inside the checkout and passes with `C:\oep-td-1046x`.
- [x] BI: BI and knowledge contracts with the upgrade contracts 91 of 91, conversion quality 6 of 6 samples, extraction 7 of 7, OCR 6 of 6, BI Chromium 15 of 15 (after `npm run build:plugin:bi`, which the OCR and Chromium suites need).
- [x] Browser e2e: assistant project (all sections), project archive 5 of 5, project files and Git 1 of 1, Sales notes 1 of 1.

## 2026-12-04 Fix the review findings on phase 1 orchestration (branch `t3/orchestration-phase1-fixes`)

[Decision record](DECISIONS.md#2026-12-04-review-of-phase-1-orchestration-delegated-commands-stay-in-the-sandbox-stop-reaches-every-delegation-and-orchestrators-are-designated)

- [x] F1/F2 (P2): delegated turns can no longer run `oep_terminal` with `cwd: "folder"` in direct or review mode; the orchestrator runs helper-written tests in the sandbox. Contract test and acceptance e2e (step 6 and the refused folder command).
- [x] F3 (P2): the owner's Stop of a parent turn cancels its queued, running and helper delegations; archiving or deleting an assistant ends the delegations of its conversations. Helper delegations keep no time limit (owner rule); Stop is the way out. Contract test and acceptance e2e (Stop of a held turn, archive of the orchestrator).
- [ ] F4 (P3): staged changes do not flow between delegations in review mode. Documented in the help topic 「專案中的多智能體協作」 and in the decision record; revisit with phase 2's file handoff.
- [x] F5 (P3): sandbox runs report changed files (acceptance e2e, `projectFiles` after a delegated sandbox run).
- [x] F6 (P3): the kept delegation reply is sanitized and then capped at 24,000 characters. Contract test.
- [x] F7 (P3): owner-designated orchestrators (migration 039) and an on-demand delegation tool group. Contract tests and the prompt budget e2e for a folder-bound specialist.
- [x] F8 (P3): helpers on a read-only binding are neither listed nor delegated to. Contract test.
- [x] Gates on Windows with synthetic data (data folder `.phase0/d`, temp `.phase0/tmp` inside the worktree): lint 973 files, typecheck, build, source scan 1,831 files with zero hits.
- [x] Related contracts (25 files, run one at a time): 247 of 248 passed. The one failure, "an explicitly selected local reference is read in its follow-up", is environmental: the test's temp file lies under `%USERPROFILE%\.t3`, which local references protect. It touches no changed code.
- [x] E2e, each run alone: acceptance (project orchestration) 1 of 1, twice; prompt budget 1 of 1 (Main 4,957 estimated tokens and 12 tool definitions; a folder-bound designated orchestrator 1,917 and 6, without the two delegation tools); project terminal 5 of 5; helper install 8 of 8; external helpers 25 of 26, the failure being the same protected-temp case for local references; delegation 4 of 4 in the final run.
- [ ] Known flake, not caused by this branch: the delegation e2e case "specialist runs, cancellations, caps, and BI receipts" sometimes fails when a child's OpenCode session creation hits "OpenCode peer ownership not verified" (750 ms peer check). Measured on this case alone: base `763c805` 1 failure in 5 runs, the commit before F7 1 in 7, this branch's head 2 in 9 after five consecutive failures at the start of the round, when the machine was busier.
- [ ] Not run in this round: the full `npm test` (the integration agent runs it), the upgrade and rollback e2e (its table lists were updated for migration 039), the browser e2e chain (so the new 「在專案中協調其他智能體」 setting was not looked at in a browser), and the installed application.

## 2026-12-04 Integrate OEP 1.0.47

[Decision record](DECISIONS.md#2026-12-04-integrate-the-web-schema-for-1047)

- [x] Merge the three local branches in order on `t3/integrate-1047`. Keep the shipped Gateway runtime, Python helper launch paths, and decision and task history.
- [x] Keep orchestration at migration 039 and move chat Workflow previews to 040. Update data reconciliation and the schema fixtures.
- [x] Run lint, typecheck, build and source scan. The scan found zero hits.
- [x] Run the Python Gateway suite (71 passed), Gateway contracts (84 passed, 1 opt-in sign-in case skipped) and desktop contracts (73 passed).
- [x] Build the public 1.0.47 desktop ZIP and setup from `b238fc0`. The release allowlisted all 128 binaries and the setup payload matched the release manifest.
- [x] Run company Workflows e2e (8 passed), builder chat e2e (1 passed) and project terminal e2e (5 passed).
- [x] Pass the full contract set in two runs (910 passed, 1 opt-in sign-in case skipped). The local API file passed 4 cases on its own after stalling in a combined run. The other 123 files passed 906 cases with four workers. The runner cleared an inherited Electron flag and kept protected-path fixtures in a separate synthetic source and data layout under `.phase0/`.
- [x] Pass all 8 packaged upgrade and rollback cases using the fresh desktop ZIP with isolated installation enabled. The populated Web schema 38 case reaches 40, preserves the queued message and pending model selection, and restores schema 38 on rollback.
- [x] Pass the isolated install and destructive-action guard case against the same desktop ZIP.
- [x] Pass all 26 external-helper e2e cases in a standalone rerun. The first run reached its seven-minute aggregate timeout. The e2e parent timeout now allows twelve minutes for the serial cases.
- [x] After dropping the helper time limit (owner rule: OEP sets no turn or time limits): lint 973 files and typecheck pass; project-delegation and product-docs contracts 10 of 10; acceptance e2e 1 of 1; delegation e2e 4 of 4 in the third full run. The first two full runs failed the known flaky case above; that case alone then passed 3 of 3.
## 2026-12-04 Resolve BI Convert MVP review findings

[Decision record](DECISIONS.md#2026-12-04-keep-bi-conversion-warnings-visible-through-review)

- [x] Preserve chart-only PPTX slides and drawing-only XLSX sheets in the rich reader and large Office projection. Verify chart titles, series, shapes and blank units with synthetic packages.
- [x] Revalidate edited Markdown against the stored source sections. Verify missing coverage, malformed tables, removed links and image references, and raw script and event-handler blocking.
- [x] Continue unattended conversions with warnings and show the count and first three findings in review and Telegram. Verify submission and warning summaries with synthetic input.
- [x] Split Gateway conversion requests and retry truncated replies. Verify the merged result with a long synthetic document and an oversized Unicode section.
- [x] Derive the saved HTML flag from the retained copy, use the catalogued unsafe external copy code, and account for accepted image bytes once.
- [x] Windows verification passed for lint, typecheck, build, and the source scan with zero hits in 1,827 files. Passed 27 BI contracts, the web i18n contract, and all eight standalone conversion-quality fixtures.
- [x] All 15 BI Chromium tests passed in three groups with separate data directories under `.phase0/`. The scheduled Telegram test verified the warning count and finding in Telegram and in the review screen. The Markdown test verified editing and publishing an immutable citation in both locales.

### Follow-up review

- [x] Check raw Markdown for script tags and event-handler attributes, including the five cases from the follow-up review. Verify that valid fences, literal section markers, and editor previews preserve the source text.
- [x] Normalize Office chart and drawing references during validation, localize missing references, and update the conversion prompt. Verify that blank connectors and header or footer logos do not count as content and legacy text comments still count.
- [x] Verify Gateway requests and retries preserve a synthetic 600-row workbook. Deduplicate returned images, warn when additional images are skipped, and report the 100-request cap.
- [x] Cache conversion checks by revision and keep both run lists available when a projection is missing.
- [x] Build the standalone BI plugin and pass all nine synthetic conversion-quality fixtures. Pass all 15 Chromium cases across three groups and targeted reruns of the two Telegram cases.
- [x] Diagnose the review checkout's `pin-verify` failure. The checkout had the OpenCode client but lacked `.phase0/assets/unpacked/opencode.exe` and `.phase0/source/openapi.json`. After `npm ci`, `scripts/phase0/fetch-pins.ps1 -WindowsOnly` verified the Windows archive, executable, OpenAPI document, and client lockfile against the 2.3.2 pin. Chromium started OpenCode 2.3.2 with the native Windows profile and disposable OEP data under `.phase0/`.
- [x] Pass lint on 970 files, typecheck, build, and the source scan with zero hits across 1,829 files. Pass 152 BI, Telegram, external helper, knowledge, attachment, plugin, and web i18n contracts, plus 87 document, delegation, and related contracts. The supplemental secret routes fixture passed with its synthetic project under the checkout's allowed `.phase0/tmp` directory.

## 1.0.47 release (2026-12-05)

- [x] Built from main `541cdc8`, which merges `t3/integrate-1047` (1.0.46 + help KB + orchestration phase 1 and fixes + BI convert MVP and review fixes + chat Workflow test run; Web schema 40). Gates: scan 0 hits; Python gateway OK; test:llm-gateway 84/85 (1 opt-in skip); desktop 73/73; contracts 928/929 (1 skip); BI quality 9/9; e2e company-workflows 8/8, builder-chat 1/1, bi-plugin 15/15; packaged upgrade-rollback 8/8, install 1/1, external-helpers 26/26, project-terminal 5/5. 128 binaries, all allowlisted.
- [x] Public setup published to the share; company setup in the internal ops folder.
- [ ] Company test PC acceptance: multi-provider orchestrator, self-help, SDE weekly v2 live run. Needs the T3 link reconnected and the repository list from the owner.
- [ ] Project documents (project memory) go into 1.0.48, after the review fixes and a re-review.

## 2026-12-05 Resolve the project-memory implementation review

- [x] Move file work and Git checks off the adapter event loop. Bound replay and test timer drift during settlement.
- [x] Preserve owner Markdown, including CRLF and decomposed Unicode. Verify partial reads and append updates on large repository documents and keep Git tracking available.
- [x] Reserve only the active documentation root alongside private OEP state. Filter mixed sandbox proposals and support undo of changes applied before a root switch.
- [x] Record dated decision corrections, include project-bound Telegram and specialist turns, rebase queued operations, recover damaged state and retain the source conversation reference in continuation drafts.
- [x] Pass Windows verification with fixtures under .phase0. Lint, typecheck and build passed, and the scan found zero hits. The full contract suite passed 922 cases with four workers and one opt-in desktop sign-in case skipped. Project Documents passed three consecutive Chromium runs in both locales. Builder chat passed 1 test and project terminal passed 5.

## 2026-12-05 Fix the project document settlement re-review findings

[Decision record](DECISIONS.md#2026-12-05-recover-interrupted-project-document-updates)

- [x] Propagate Windows sharing violations, preserve the journal and owner bytes, and confirm replay writes one decision and one receipt without quarantining state.
- [x] Keep large handoffs compact, project the current verification, resolve the latest task statuses, and settle safe operations when an owner line prevents an edit.
- [x] Reuse the workspace workers, retire terminal replay candidates, report skipped terminal paths, preserve history through a root switch, retain original decisions, and defer Git maintenance on timeout.
- [x] Wait for the broker, composer and persisted document update in Chromium. Pass Project Documents three consecutive times in both locales, builder chat once, and all five project terminal cases.
- [x] Run lint, typecheck, build and source scan on Windows. The scan found zero hits. Across the full run and targeted reruns, 924 contracts passed and the opt-in desktop sign-in case was skipped. The reference and host-grant fixtures used separate source and data folders under `.phase0/`.
- [x] Measure ten settlements with a 20 ms event-loop monitor. The 99th percentile and maximum were both 34.8 ms, and the maximum timer drift was 14.9 ms during the focused contract run.

## 2026-12-05 Close the project memory follow-up findings

[Decision record](DECISIONS.md#2026-12-05-scope-project-history-to-projects-that-used-docs-mode)

- [x] Preserve tracked owner history in projects that use only `.oep/`. Verify normal document settlement, stable Git exclusions, and helper input and proposals for an owner file under `docs/history/`.
- [x] Append task updates at the 1 MiB boundary and retain in-place updates for eligible smaller files. Verify the original bytes and the latest task status.
- [x] Block project document writes when Git output overflows, while still deferring maintenance on a timeout. Verify that startup records lasting failures once and retries temporary unavailability.
- [x] Run the TypeScript and Windows Python task parsers against the same fixture of malformed session fields and unusual Unicode lines.
- [x] Pass lint, typecheck and build, three consecutive Project Documents Chromium runs in both locales, builder chat, and all five project terminal cases.

## 1.0.48 release (2026-12-05)

- [x] Built from main `be90397`: 1.0.47 + project documents (project memory), after three independent reviews and their fixes. Gates: scan 0 hits; Python gateway OK; test:llm-gateway 84/85 (1 opt-in skip); desktop 73/73; contracts 932/948 in the first run, where 15 failures came from my TEMP override inside the repo (`project-folder-invalid`) — the 7 affected files rerun with normal TEMP pass 73/73; BI quality OK; e2e project-documents 3/3, company-workflows 8/8, builder-chat 1/1, bi-plugin 15/15; packaged upgrade-rollback 8/8, install 1/1, external-helpers 26/26, project-terminal 5/5. 128 binaries, all allowlisted.
- [x] Public setup published to the share; company setup in the internal ops folder.
- [ ] Owner trial of project documents in the installed GUI (`.oep/` default; switch to `docs/`; Continue unfinished work).
- [ ] Phase 2: give helpers a public-only HANDOFF, add a Gateway summarizer, and resume the same helper across conversations in a project.

## 1.0.49 release (2026-12-05)

- [x] Built from main `242053e`: 1.0.48 plus help coverage. Every GUI anchor (76/76) now has a bilingual help topic, a test enforces the coverage, OEP UI questions route to OEP help before company knowledge, and the Settings → Integrations / Atlas topic is added. Gates: lint, typecheck, build, scan 0 hits; desktop 73/73; contracts 952/953 (1 skip); packaged upgrade-rollback 8/8, install 1/1, external-helpers 26/26. 128 binaries, all allowlisted.
- [ ] Owner re-asks 「設定中的整合是幹嘛用的，為什麼跟atlas有關」 in the installed GUI.
- [ ] Gemini Google sign-in failure: waiting for the machine, account type and error screenshot.
- [ ] Company test PC: reconnect at its current address, then the 1.0.49 acceptance (needs upgrade approval).

## Knowledge Base sources review fixes (2026-12-05)

- [x] Read working-tree files for local and SharePoint imports. Scope local Git transport to explicit remotes and isolate Git configuration.
- [x] Route new and previous Knowledge Base builds to their owner. Keep the two target catalogs separate and reject legacy draft imports from the Knowledge Base plugin.
- [x] Detect OneDrive conflict copies, recover dead folder writers, reuse identical editions, and retain three generations.
- [x] Provide Stop for user-initiated Git transfers and document SSH agent setup in both help languages.
- [x] Keep legacy Git subscriptions static and retain manual retry in the legacy publishing view.

## Knowledge Base sources follow-up (2026-12-05)

- [x] Restore Windows OpenSSH connections and verify that Stop closes the connection and tears down the Git, shell, and SSH processes.
- [x] Save over a plain folder edition after checking its observed digest, and accept ordinary versioned package names alongside a OneDrive source.
- [x] Respect cross-host folder locks, reuse the process start time, and document manual recovery in both help languages.
- [x] Allow 30 minutes for background publishing commands and remove stale Git locks after stopping an OEP-owned checkout operation.
## 2026-12-05 Address the KB server independent review

[Decision record](DECISIONS.md#2026-12-05-harden-kb-transport-recovery-and-deployment)

- [x] Forward gzip for Git negotiation and exercise clone and incremental fetch with 48 branches over LAN and the simulated tunnel using Git v0 and v2.
- [x] Issue server-only LAN certificates, surface expiry in status and logs, and add offline certificate renewal.
- [x] Recover after a KB server crash with the Windows Job helper and a PID creation-time lock. Commit post-receive events and reconcile missed updates while clients stay connected.
- [x] Pin WinSW, deploy the built service and hooks into a protected directory, add ACL verification and explicit repair, retire expired credentials, and require member re-enrollment after restore.
- [x] Record ref history and protect deleted or displaced tips. Send REST branch creation through Git receive-pack. Bound inspection time and measure large synthetic pushes through the simulated tunnel.

## 2026-12-05 Close the KB server re-review findings

[Decision record](DECISIONS.md#2026-12-05-complete-kb-server-hardening-after-re-review)

- [x] Refuse ACL repair before any filesystem change when PowerShell lacks elevation. Release the guard before changing ownership and require an administrator-controlled installation path.
- [x] Measure the full Windows ACL walk on 10,000 synthetic files. Keep the full check after it completed in 1.31 seconds.
- [x] Record upgrade baselines without replay events, limit new history refs to displaced tips, and pack refs periodically.
- [x] Select renewed TLS keys and certificates atomically, detect mismatches at startup, and document legacy lock recovery.
- [x] Suppress the internal Gitea pull-request URL and assert that native Git push output contains neither the loopback address nor the internal repository path.

## 1.0.50 release (2026-12-05)

- [x] Built from main `5764c00`: 1.0.49 + `oep.kb-sources` (multi-source knowledge plugin duplicated from BI Knowledge: local folder, OneDrive-synced SharePoint, Git with init/clone/commit/pull/push/branch; import-only consumption; frozen legacy Git subscriptions) + the `apps/kb-server` knowledge server on the development PC (shipped in the repo, NOT in the desktop release, NOT installed yet). Each went through two or three independent reviews plus fixes. Release fix: ship only third-party npm packages and exclude the knowledge server workspace.
- [x] Gates: lint, typecheck, build, scan 0 hits; desktop 73/73; contracts 972/973 (1 skip); kb-server with real Gitea 16/16; compliance 4/4; release determinism 1/1; e2e bi-plugin 15/15, kb-sources 1/1, project-documents 3/3, company-workflows 8/8; packaged upgrade-rollback 8/8, install 1/1, external-helpers 26/26, project-terminal 5/5 (run on the first, failed build attempt's tests — the helper and terminal suites do not depend on the zip). 128 binaries, all allowlisted.
- [ ] Install the knowledge server on the development PC, LAN only. Owner approved on 2026-12-06; that PC is the development PC and needs no IT approval. The elevated one-shot installer is ready outside the repo (virtual account `NT SERVICE\OepKnowledge`, network set to Private, firewall TCP 3180 from 10/8, 172.16/12 and 192.168/16). Waiting for the owner to run it.
- [ ] Outside access through a named Cloudflare tunnel: deferred. Owner decided on 2026-12-06 to open the LAN only for now; it needs a domain on the owner's Cloudflare account and IT agreement first.
- [x] Wire the plugin's development-PC source to the server (live sync). Shipped in 1.0.51.
- [ ] Two-PC live test with the company test PC (blocked: the company test PC's T3 link needs HTTPS; its firewall must not be changed).

## 2026-12-05 Add live Knowledge Service subscriptions

- [x] Connect with a member token, confirm the LAN certificate fingerprint, and provision, clone or update BI repositories using the knowledge Git runner.
- [x] Follow a managed repository branch, resume from the event cursor, verify editions and activate them with incremental search indexing. Add bilingual connection and subscription controls and help.
- [x] Pass all six live integration cases with pinned Gitea and the simulated tunnel hop. The latest loopback run measured 4.835 seconds from the accepted push to searchable evidence. Verify that 1.0.50 data upgrades with its existing search results intact.
- [ ] Verify the deployed service from two separate PCs after installation.

## 2026-12-06 Address the live Knowledge Service review

[Decision record](DECISIONS.md#2026-12-06-apply-verified-git-order-and-bound-live-knowledge-service-caches)

- [x] Activate verified Git heads across clock skew and reverts. Resubscribe from the current head to recover from rewritten history.
- [x] Respect Library removal during refresh and on restart. Tie live background work to the Knowledge Base plugin lifecycle.
- [x] Bound edition and search history to three verified editions per live vault.
- [x] Share a service event stream across subscriptions. Retry rate-limited Git transfers with backoff and jitter, and expose fetch timeout and certificate trust recovery.
- [x] Cover out-of-order editions, reverts, divergence recovery, removal, rate limiting, fetch timeout, certificate transitions, and more than eight subscriptions with synthetic fixtures.

## 2026-12-06 Close the second live Knowledge Service review

[Decision record](DECISIONS.md#2026-12-06-keep-live-sync-within-the-member-quota-and-bound-import-cleanup)

- [x] Coalesce branch metadata across subscriptions, pace cache misses, and respect the member's metadata cooldown. Exercise 30 subscriptions and an injected 60-second `Retry-After` with a simulated clock.
- [x] Index blob references and migrate workflow attachment hashes from 1.0.50. Exercise GC with 50,000 unrelated passages and with a workflow photo that shares an expired passage's hash.
- [x] Wait for the reconciliation journal and time every phase of one push-to-search measurement.
- [x] Show the replacement certificate's issuer and fingerprint in both locales. Prompt for administrator confirmation and require the displayed fingerprint on confirmation.
- [x] Check Git ancestry from the resubscription head even when its edition fails validation.

## 1.0.51 release (2026-12-06)

- [x] Built from main `16ef9af`: 1.0.50 + the development PC live sync for `oep.kb-sources` (three review rounds; push-to-search 2.6–3.8 s on loopback) + Gemini CLI tool restrictions through its Policy Engine (two review rounds; Gemini 0.71+ rejected `--exclude-tools`). The TOML parser is a test-only dependency; production checks the policy file by its exact bytes.
- [x] Gates: lint, typecheck, build, scan 0 hits; desktop 73/73; contracts 981/982 (1 skip); llm-gateway 84/85 (1 skip); kb-server 16/16; kb-openlab-live 17/17; compliance 4/4; determinism 1/1; e2e bi-plugin 15/15, kb-sources 4/4, company-workflows 8/8, external-helpers 28/29; packaged upgrade 9/9 (after fixing a stale test), install 1/1. 128 binaries, all allowlisted.
- [x] Fixed a stale packaged test: `upgrade-quarantined-helper` expected OEP's own helpers, removed in 1.0.46; it now checks the changed-binary guard on a shipped third-party executable.
- [ ] Flaky, pre-existing: e2e external-helpers "under an owner cap of one, a helper turn runs in its place ahead of Gateway turns" fails about 2 in 5 runs on main before this release too (`c288567`). The `finishedAt <= gateway-2 start` assertion races at millisecond scale. Fix the ordering assertion or the seat hand-off.
- [ ] Live Gemini turn with a signed-in account (the development PC's Gemini is not signed in).

## 2026-12-07 Simplify project chat with external helpers

- [x] Remove the per-message file list from the composer and its drafts. Use the whole bound project folder for composer sends and retain `projectFiles` support for the API and saved pending messages.
- [x] Update bilingual help and cover whole-folder staging in the browser regression and the external-helper suite.

## 2026-12-07 · Project folder permissions on large NTFS trees

- [x] Reproduced the folder conflict reported on 1.0.42 using the matching code path in the development checkout and synthetic nested files. An 80,000-file grant took 10.62 seconds with a longer worker deadline and exceeded the original eight-second worker limit.
- [x] Run grants and compensation asynchronously, preserve atomic settings and channel updates, and recover unfinished ACL changes on startup.
- [x] Show permission preparation and localized folder errors. Surface bounded reason codes in the adapter log and Doctor, including PowerShell execution-policy failures.
- [x] Add Windows contracts for inherited grants, rollback and recovery, timeout classification, and overlap.
- [x] Identify archived and active projects that still hold the folder. Retry tracked releases, request fresh permissions for recreated folders, and show a specific error for conflicting ACL rules.
- [x] Keep the create button visibly busy and show the localized failure when the request ends. Reproduce and fix the false discard prompt on the Model Providers page in Chromium.
- [x] Verify the ACL review findings with regressions for Doctor recovery, settings revisions, live reservations, legacy ACL compensation, Unicode release profiles, and the existing-assistant binding dialog.
- [x] Store the original path and directory identity on grants in migration 041. Exercise the actual release path with Unicode folder names.
- [x] Track Doctor failures per folder and treat validation-stage access denials as selection refusals.

## 2026-12-07 · Project opening latency

[Decision record](DECISIONS.md#2026-12-07--reuse-windows-folder-probes-when-opening-projects)

- [x] Measure first and repeat opening, explorer requests, Git and project memory with synthetic small, medium, large and Git projects on Windows.
- [x] Reuse the Windows read worker and start the Explorer list alongside its watcher. Keep fresh directory identity, volume and DACL checks and preserve pinned preview and write handling.
- [x] Refresh Git status when opening a watcher subscription without waiting for the ordinary file-change cooldown.
- [x] Cover multiple requests to one worker, DACL revocation, replaced folders and reparse-point rejection. Exercise eight warm Explorer opens of a 5,000-file project against a CI budget.

## 2026-12-07 · Project ACL release review before 1.0.52

[Decision record](DECISIONS.md#2026-12-07--release-project-acls-by-stored-directory-identity)

- [x] Extend migration 041 to backfill the original path and directory identity. Check the saved identity before releasing a grant and verify the migrated values during upgrade.
- [x] Exercise the real release path for Unicode folder names and verify that a replacement folder keeps its permissions.
- [x] Track Doctor failures by folder and keep selection denials informational.
- [x] Document recovery from an interrupted archive or delete. Check that a failed settings revision restores the original DACL.

## 2026-12-07 · Harden pooled project file requests before 1.0.52

[Decision record](DECISIONS.md#2026-12-07--bound-pooled-windows-file-probes-and-pair-replies)

- [x] Bound individual probes and verify the request sequence in each reply. Cover cancellation, worker exit and respawn, stale replies, and the missing Python diagnostic.
- [x] Verify that a replacement directory carrying the original grant still fails the inode check.
- [x] Test that Explorer loads the listing while the watcher connects and that a new watcher wakes a pending Git cooldown.

## 2026-12-07 · Close the legacy folder grant review

[Decision record](DECISIONS.md#2026-12-07--recover-legacy-folder-grants-before-release)

- [x] Recover legacy grants when the directory identity can be verified. Keep unresolved records informational and cover parent and child bindings, missing paths, and case-only renames.
- [x] Preserve ACLs on directories still bound under another key. Repair old development schema 041 with the journal intact and verify the upgrade to 042.
- [x] Require the transaction seal for edits that reuse a grant, unbinding, and handover. Bound and clear Doctor validation failures, and verify the Main assistant overlap label in both browser locales.

## 2026-12-07 · Release 1.0.52

- [x] Merge the async project ACL grant, the Gateway-free helper access with the model picker (migration 043), and the project header panel (host, Git, sub-agent lineage).
- [x] Gates on main 2003317: lint, typecheck, scan, build, both plugins, desktop 73/73, contracts 1055/1055 (1 skipped), llm-gateway 84/84, kb-server 16/16, kb-live 17/17, compliance 4/4, e2e bi 15/15, kb-sources 4/4, company workflows 8/8, project panel 6/6, gateway catalog 2/2, determinism 1/1. External helpers 35/36: the known flaky "owner cap of one" test passed 3/3 when rerun alone.
- [x] Packaged upgrade 9/9 and isolated install 1/1. Public setup published to the share with SHA256SUMS; 1.0.51 archived; company setup kept with the internal company material.
- [ ] Follow-ups from the final reviews: same-identity orphan grant under another key should report "releasing" (ACL minor); a time-bound "folder moved" Doctor hint; catch `releaseGrants` rejections; the picker's per-model catalog nit (Antigravity last-used model); `web_conversation_models` foreign-key cleanup; stabilize the "owner cap of one" helper test.
- [ ] Owner live checks after installing 1.0.52: Antigravity sign-in and reply, Gateway-free helper use, the model picker, the project ⋯ panel, and the colleague's project creation.

## 2026-12-07 · Project orchestration on by default (review follow-ups)

- [x] Merge `t3/project-orchestrator-default-on` (migration 044 `agent_orchestration_choices`, no row means on). Review: OK to merge, no blocker or major.
- [x] Review M1: a delegation request now names every missing step. A Gateway assistant without a project folder is told to choose one; a helper conversation also names a missing folder or orchestration that is turned off.
- [x] Review M3: 「子代理商」 (sub-distributor) no longer offers the delegation tools.
- [ ] Prompt budget: the e2e has failed since 1.0.47. Root cause: the Workflow/Skill availability guidance (6967108, merged with f30bee1 on 12-04, plus the test-run line from 2e7689f) adds about 691 tokens to every Web turn, including a plain "OK". Send it only on turns that mention workflows or skills, or record a decision and raise the baseline. The orchestration assertions the review added (M2) do not run until this is fixed.
- [x] Delegation e2e "Telegram Main and BI route durable notices" fails on main as well ("Specialist must reach the Gateway"). Fixed 2026-12-09 on `t3/fix-telegram-delegation`: the source is read from the central Web store; contract test `tests/contract/channel-delegation.test.ts`; delegation e2e 4/4. [Decision record](DECISIONS.md#2026-12-09--telegram-main-delegates-again-read-assistant-settings-from-the-central-store)
  - Cause found 2026-12-09 (main `47e0ade`): `DelegationService.invoke` calls `store.conversationSource()` on the Telegram channel store. That store has no `agent_model_sources` table, so the call throws `no such table: agent_model_sources` and Main gets `DELEGATION_HANDOFF_UNAVAILABLE`.
  - This came in with `9485d29` (2026-12-07, "Honor conversation sources…").
  - Telegram Main could not delegate until the source was read from the central Web store (done).
- [ ] Review nits: N1 (a read-only binding can delegate to a writable assistant of the same folder; record in DECISIONS); N2 (`explain` in synthetic test mode).

## 2026-12-07 · External helpers read the bound project in place

[Decision record](DECISIONS.md#2026-12-07--let-external-helpers-read-the-bound-project-folder-in-place)

- [x] Replace the 400-file project copy with an edit area, a full file-name index and an "OEP project access" prompt section; show a notice when the index is incomplete.
- [x] Pass read-only project access per provider (Claude Code Read/Edit rules, Gemini include folders and write-deny policy) and keep the Codex sandbox unchanged.
- [x] Collect edits against the real folder, refuse files changed during the turn, and carry pending edits and deletions into the next turn.
- [x] Ask once per path outside the project (Allow / Deny card, conversation-wide grant) and refuse confidential projects with a Gateway hint; replace the classification select with a 「機密專案」 checkbox.
- [x] Contracts for the index, provider arguments, the Gemini policy, path requests and grants; e2e for a 458-file project whose third folder the old copy cut, review and direct modes, Allow / Deny and the confidential refusal with a working Gateway turn.
- [ ] Live probes with real CLIs: Claude Code path rules on Windows drive and UNC paths, Codex Windows sandbox reads outside the edit area, Gemini policy patterns, and whether Cursor writes into the real folder.
- [ ] Remove old `agents/<helper>/external-sessions/` copies left by earlier versions.
- [ ] Allow helper edits to project files whose names contain spaces or non-ASCII characters (`scopedPath` workspace mode refuses them today).
- [ ] 1.0.53 release notes: projects already marked confidential refuse external helpers after the upgrade.
- [x] Review fixes (2026-12-07): Cursor runs `--mode ask` on project turns or is refused; Gemini writes only under the edit area (allowlist) and granted files stay read-only; confidential is checked for every origin (Web, Telegram, workflows, delegation, resend); the continuity scope carries an `overlays` marker; secret-name read rules for Claude Code and Gemini plus one prompt line; an 8 MiB index cap; folder and over-20 MiB edits skipped with a note; `\\?\`, `\\.\`, `\\localhost\c$` and bidi characters in path requests; `grantPath` turns always queue; a second answer is 409.
- [ ] Cursor project edits: write OEP's own `.cursor/cli.json` with `deny Write(<path>/**)` for the project and each allowed path, run with `--sandbox enabled`, and verify both live on Windows before Cursor edits come back.
- [ ] Live check of Codex reading outside the edit area on Windows (review M5).
- [ ] Review items m2, m6 and m9 and the review nits of 2026-12-07 (see the review thread).
- [ ] Gemini wildcard patterns that only happen to match a secret name (`read_many_files` `**/.en*`, `**/.[e]nv`, `**/*` with default excludes off, `**/server.p?m`) can still read secret-named files; named secrets, percent escapes, `~` short names and NTFS streams are denied for `read_file`, `read_many_files`, `glob` and `grep_search`.
- [x] Re-review fixes (2026-12-07): Gemini path rules read `file_path` only; `%` denied in write paths and percent escapes in read arguments; relative `replace` denied with project access and the Gemini prompt asks for absolute edit paths; Cursor runs `--mode ask --sandbox enabled` and its help must offer `ask`; the path card warns when a path holds OEP's data folder; queued turns of a project that became confidential are refused at dispatch.
- [ ] Live check with a signed-in Cursor Agent on macOS or Linux: in `--mode ask --sandbox enabled` it still reads the bound project and allowed paths, and neither writes there nor runs a shell command that writes; decide on `--add-dir` from the result.
- [x] Refuse Cursor project and allowed-path turns on Windows before Cursor starts (Cursor 2026.11 has no sandbox there and exits with `--sandbox enabled`); Cursor turns without a project keep working. Gemini read and search tools are denied `~` short names, NTFS streams and secret names ending in a dot or space.
- [ ] Revisit Cursor project turns on Windows with a signed-in Cursor: whether `--mode ask` with `--sandbox disabled` and Cursor's allowlist approval mode keeps it from writing the project and from running writing shell commands (rejected option (a), DECISIONS 2026-12-07), or whether a newer Cursor ships the Windows sandbox.
- [x] Claude Code project turns pass `--add-dir` for the project and allowed folders (`--restricted` blocked every read outside the work folder in the live test); an allowed file brings its folder with every other entry denied by name; a request for an already-readable path ends with a note instead of a card. Live whole-folder check and write probe pass with Claude Code 2.1.337 (DECISIONS 2026-12-07).
- [ ] Claude Code allowed file: an entry created in the file's folder after the turn starts is not denied; a folder over the 16,000-character deny budget refuses the turn. Move the deny rules to a `--settings` file if either shows up in practice.
- [ ] An edit area path containing `~` or a segment ending in a dot or space blocks every Gemini write (the bypass rules match it); a project file named `oep-deletions.txt` cannot be edited.

## 2026-12-07 · Release 1.0.53

- [x] Merged: project orchestration on by default (migration 044), shared conversation memory across AI switches, helpers reading the bound project folder in place (consent card, confidential checkbox), Claude Code `--add-dir` under `--restricted`, and the relaxed quoted-reply rule.
- [x] Live check with the real Claude Code 2.1.337 on a synthetic 3,105-file project: the reply named all three chip folders, the edit request was queued for review, and a direct write was refused.
- [x] Gates on main 59f0df3: lint, typecheck, scan, build, both plugins, desktop 73/73, contracts 1088/1088 (1 skipped), llm-gateway 84/84, kb-server 16/16, kb-live 17/17, compliance 4/4, e2e bi 15/15, kb-sources 4/4, external helpers 44/44 + install 8/8, company workflows 8/8, project panel 6/6, gateway catalog 2/2, project orchestration 1/1, determinism 1/1. Known failures also on 1.0.52: prompt budget, delegation "Telegram Main and BI route durable notices".
- [x] Packaged upgrade 9/9 and isolated install 1/1. Public setup and the new Knowledge-Base.oepplugin (connect code) published with SHA256SUMS; 1.0.52 archived; company setup kept with the internal company material.
- [ ] Release note: projects already marked confidential refuse external helpers after the upgrade; Cursor is refused for project turns on Windows.
- [ ] `test:e2e:desktop` fails the same way on 1.0.52 and 1.0.53 (`#session-gateway-status` no longer visible after the model picker change): update the test.
- [x] ~~Owner steps: redeploy the KB server on OpenLab for the connect-code launcher, then verify UAC → clipboard → Teams.~~ Superseded on 2026-12-07 by Marketplace sign-in; see 受管理知識庫服務.

## 2026-12-08 · Release 1.0.54

- [x] Merged: Knowledge Server sign-in with the Marketplace account through single-use identity tickets (connect code removed), with the follow-up fixes (no retry loop on a refused fresh ticket, Marketplace outage shown as offline, 2-minute renewal back-off, Gitea readiness before redeem, audience check at KB startup).
- [x] Gates on main 725601a: lint, typecheck, scan, build, both plugins 9/9, desktop 73/73, contracts 1095/1095 (1 skipped), llm-gateway 84/84, kb-server 19/19, kb-live 17/17, compliance 4/4, e2e bi 15/15, kb-sources 4/4, external helpers 44/44 + install 8/8, company workflows 8/8, project panel 6/6, gateway catalog 2/2, project orchestration 1/1, determinism 1/1. Known failures also on 1.0.52/1.0.53: prompt budget (system 3488 estimated tokens, budget 2972), delegation "Telegram Main and BI route durable notices".
- [x] Packaged upgrade 9/9 and isolated install 1/1. Public setup and Knowledge-Base.oepplugin published with SHA256SUMS; 1.0.53 archived; company setup kept with the internal company material.
- [x] Ops: the KB install script sets `OEP_KB_MARKETPLACE_ORIGIN` and `OEP_KB_MARKETPLACE_FINGERPRINT` and restores them afterwards.
- [ ] Owner steps, in order: update the Marketplace to 0.1.2 (Marketplace commit 6411d20b); rerun the elevated KB install script; install OEP 1.0.54; live check with a real Marketplace account (connect, disabled account refused, `member revoke` ends access at once).
- [ ] Release note: KB sign-in needs Marketplace 0.1.2 or later; projects already marked confidential refuse external helpers; Cursor is refused for project turns on Windows.
- [ ] `external-copy-unsafe` ("無法驗證外部幫手的工作副本") names no file, so neither the person nor a developer can tell which entry was refused. A colleague hit it on 1.0.51 when delegating to Codex (project copy of up to 400 files; likely a blocked name such as `config.toml`, `AGENTS.md`, `.env`, a `staging-` folder, a path over 16 levels or a case-only duplicate). 1.0.53 no longer copies the project, so this path now covers only attachments, edit-area files and returned edits. Proposed: report the refused relative path and rule (owner decision pending).

## 2026-12-08 · Applications rename and Claude Code-style plugins (owner decision)

- [x] Design proposal: rename scope (UI, help, SDK repo, IDs, `.oepapp`, Marketplace package type) with backward compatibility; plugin install sources (file, folder, git, Marketplace); mapping of Skills, MCP, commands and subagents onto Gateway agents and each external helper; per-agent enable UI; hooks shown as unsupported. See DECISIONS 2026-12-08 and [the proposal](design/PROPOSAL_APPLICATIONS_AND_PLUGINS.md) (design only; 12 owner questions in section F).
- [x] Owner answers to the proposal's section F questions before phase 1 starts (all twelve answered, DECISIONS 2026-12-08).
- [x] Phase 1 rename on branch `t3/rename-plugins-to-applications` (not pushed): UI, zh-TW/en, help topics `applications` and `application-development`, guides; `.oepapp` and `oep.app/v1` beside `.oepplugin` and `oep.plugin/v1` (contract 1.2.0); `/api/applications` with `/api/plugins` as an alias; worker module `oep_app` with `oep_plugin` as an alias; builder and proposal kind `application` (stored `plugin` still read); BI and KB built as `.oepapp`; rename notice on the Applications tab; Marketplace reads kind `application` and keeps sending `plugin` until advertised; desktop and web accept the `application` attention target. Upgrade and rollback against 1.0.54 covered by `tests/e2e/application-upgrade.test.ts`. See DECISIONS 2026-12-08 「Applications rename phase 1」.
- [ ] Live check of phase 1 on a disposable desktop install: upgrade 1.0.54 with BI and KB installed, open both, install a `.oepapp`, roll back.
- [ ] Remove the rename notice and the old 外掛/插件/plugin help tags after two releases (§F 11); then phase 2 can use 外掛 for plugins.
- [ ] Phase 1b (code move to Application names, DOM IDs, capability tab key `plugins`, attention group, doctor area) and phase 1c (SDK in the OEP-plugin repository, `oep-app` CLI, developer Skill text).
- [ ] Marketplace server: advertise kind `application` and accept `oep.app/v1` with `application/vnd.oep.app+zip`; until then `oep.app/v1` packages cannot be published.
- [ ] Implement plugin install and per-agent enable; Claude Code helper gets enabled plugins natively; others get the mapped Skills/MCP.
- [ ] Owner answers to the proposal's section F questions before phase 1 starts.
- [ ] Implement the rename with `.oepplugin` compatibility; update the KB/BI packages, help and acceptance item.
- [x] Phase 2, plugin install core (branch `t3/plugin-install-core`): Claude Code format parser and validator (B.1 rules, validator texts from `claude plugin validate` 2.1.337); install from a folder, a ZIP or a public HTTPS / local Git repository; OEP-owned read-only copy with per-file SHA-256 and a set digest, checked on every detail view and at start; Web migration `045_agent_plugins.sql` (`agent_plugins`, `agent_plugin_components`); 能力 → 外掛 list, detail and install preview with every component, the exact MCP command lines and 「Hook（尚未支援）」; update, 回退, 移除外掛 with 保留外掛資料; daily update check for Git sources shows 「有新版本」. Hooks never run. Tests: `npm run test:e2e:agent-plugins` (8 contract + 3 e2e, including Chromium). See DECISIONS 2026-12-08 「Plugin install core」.
- [x] Phase 2 security review fixes (same branch, 2026-12-08): no file-system lookup of UNC, `//`, device or outside MCP paths in the preview (shown as unknown); UNC and `file://host` Git sources refused; case variants of hooks, `.mcp.json` and the manifest listed and stripped; frontmatter `hooks` in Skills, commands and agents listed and removed from the helper view; 信任目前版本 lists changed, added and removed files; Git size and file count checked with `git ls-tree` before checkout; inline `!` preprocessing found anywhere and in commands; MCP `env` values shown (secret-looking names hidden); root `.git/` skipped in ZIPs; Windows device names refused as plugin names and versions; ZIP symlink check aligned with fflate and each entry's CRC-32 verified; open-handle identity checked against `lstat`. Tests added for each, plus ZIP bombs, size mismatches, unsafe entry names, Git URL injection and uninstall with a junction in the data folder. See DECISIONS 2026-12-08 「Plugin install core」, security review follow-up.
- [ ] Plugin folder reads on Windows: a parent folder swapped for a junction and swapped back between the folder's real-path checks and a file's `lstat` could still let one outside file be read (each file's handle is compared with its `lstat`, and each folder's real path is checked before and after its listing). Closing it fully needs handle-relative opens, which Node does not offer without a native module. Low risk: it needs code already running as the owner during the install read.
- [ ] Phase 2 follow-ups: private Git repositories through the owner's existing Git sign-in (only public HTTPS and local paths work now); the 外掛來源 (Marketplace) button and Codex conversion (phase 6); secure entry for `userConfig` values and the per-agent checklist in the install preview (phase 3); rebase if phase 1 (rename) lands first or another branch also claims migration 045.
- [ ] `npm test` on main `2a6fcca` (2026-12-08) fails 「revised Workflow offers a typed chat preview…」 (`tests/contract/chat-workflow-preview.test.ts`, Probe deadline expired after about 50 s) and once 「KB Git history retains and packs only old tips…」 in a full run, while both pass alone. It passed in the 09:13 gate the same day, so it looks load-dependent (several OEP sessions were running on the machine). Needs a look at the 20–30 s waits in that test.
- [x] Phase 3, Gateway agents (branch `t3/gateway-agent-plugins`, not pushed): a plugin is turned on per agent as a whole (`agent_capabilities` kind `plugin`); 外掛 checklist in the agent settings with 安裝外掛, and 「同時啟用於」 in the install dialog with only the opening agent preselected. Each turn gets the agent's own grants plus its enabled plugins' Skills (named `<plugin>-<skill>`, 64-character limit with a hash on overflow or collision), plugin-owned custom MCP servers (trusted at install, update, rollback and 信任目前版本; reloaded or 「需要重新啟動」 when they change) and `/plugin:command` (composer palette and channels, expanded by OEP under 「執行外掛指令」). Plugin settings (`userConfig`) in the plugin details, sensitive values through the MCP credential path. `oep_terminal` folder commands inside a plugin get `CLAUDE_PLUGIN_ROOT`, `CLAUDE_PLUGIN_DATA` and `CLAUDE_PROJECT_DIR`. Plugin Skills appear read-only in the Skill library and plugin servers read-only in 能力 → MCP. Plugin agents are stored and shown as not run (phase 3b). Web migration `046_agent_plugin_bindings.sql`. Hooks never run. Tests: `npm run test:e2e:agent-plugins` now 36 (10 new contract tests in `agent-plugin-bindings.test.ts`, the new Gateway turn e2e `agent-plugin-turns.test.ts`, and the Chromium test extended for 「同時啟用於」 and 安裝外掛 from agent settings). See DECISIONS 2026-12-08 「Plugins on Gateway agents (phase 3)」.
- [x] Phase 3 review fixes (branch `t3/gateway-agent-plugins-fixes`, not pushed, 2026-12-08): plugin MCP programs are resolved and trusted only with consent (a PATH or `user_config` change pauses the server for 信任目前版本); secrets and derived credentials are deleted on uninstall (also with 保留外掛資料), and credential names carry a per-install key (Web migration `047_agent_plugin_install_keys.sql`; earlier rows keep their names until removed); servers wait for their secret settings and derived values follow every change; relative paths outside the copy stay 「未檢查」; archive and restore re-derive plugin servers; 「同時啟用於」 writes through the agent revision; a queued `/plugin:command` whose plugin changed fails with 「外掛指令送出後，外掛已停用、移除或更新…」; plugin servers' allowed projects are editable in 能力 → MCP. New tests prove isolation: another agent naming the plugin's Skill, tool or file, Telegram expansion for the bound agent only, mid-turn disable, a pending runtime restart. See DECISIONS 2026-12-08 「Plugins on Gateway agents (phase 3)」, review follow-up.
- [x] Phase 4, Claude Code helper (branch `t3/claude-code-helper-plugins`, not pushed, 2026-12-09): an agent with enabled plugins runs Claude Code with a plugin profile (no `--safe-mode`, one `--plugin-dir` per plugin, `Skill` added, `--allowedTools` lists only the enabled plugins' MCP servers, hooks off, disposable `CLAUDE_CONFIG_DIR`); the view per run is built from the checked stored copy without hooks, `bin/`, LSP, monitors, output styles, workflows or themes, with frontmatter `hooks`/`permissionMode`/`mcpServers`/`allowed-tools` removed and plain settings substituted; MCP servers start natively only with the program trusted at consent (a changed one is paused with 「重新信任此版本」), UNC/device/relative arguments refused, secrets only in the view's `.mcp.json`; `/plugin:command` passes through and the composer lists it; plugin agents run through `Agent`. Claude Code before 2.1.295 gets the mapped Skills and expanded commands as text, and the UI says so. The argument check lists `--plugin-dir`, `--settings` and `--no-chrome` for 2.1.295 and later. Tests: new `tests/contract/claude-helper-plugins.test.ts` (6), 2 in `agent-plugin-bindings.test.ts`, 1 in `agent-plugins.test.ts`; `test:e2e:agent-plugins` 48/48, `test:e2e:external-helpers` 44/44 + 9/9. See DECISIONS 2026-12-09 「Plugins on the Claude Code helper (phase 4)」.
- [x] Phase 4 live check (not CI), 2026-12-09, Claude Code **2.1.337**, isolated OEP data folder and Claude config folder under `.phase0/tmp`, synthetic-notes installed and enabled through OEP's registry and bindings, view staged by `stageClaudePlugins`, arguments from `cliArgs`: `system/init` listed plugin `synthetic-notes@inline`, Skills `synthetic-notes:hello` and `synthetic-notes:summarize`, command `synthetic-notes:hello`, agent `synthetic-notes:reviewer`, MCP `plugin:synthetic-notes:echo` connected with tool `mcp__plugin_synthetic-notes_echo__echo`; the model called the echo tool (`LIVE-ECHO-42` returned) and the reviewer agent through `Agent`; `/synthetic-notes:hello Tester` ran the Skill natively; no permission denials; the hook marker never appeared (plugin data folder, view and stored copy). Script: `.phase0/tmp/live-claude-plugins.ts` (not committed).
- [x] Phase 4 review fixes (branch `t3/claude-code-helper-plugins-fixes`, not pushed, 2026-12-09). Gateway checked for findings 1 and 2: not affected (a test was added for literal `{env:}`/`{file:}`/`${}`). See DECISIONS 2026-12-09 phase 4 「Review follow-up」. Changes:
  - Plugin MCP servers on the helper start through `scripts/windows/plugin-mcp-launcher.mjs`: cwd is the stored copy; the environment is the essentials plus declared values, with `PYTHONSAFEPATH=1` and no `PYTHONPATH`/`NODE_PATH`/`NODE_OPTIONS`; the program's SHA-256 is checked against consent.
  - Secrets live only in a per-run spec file outside the views, with `Read` denied.
  - A server with `${` left after OEP's substitution is paused with reason `variable`.
  - Agent `memory:` and a root `settings.json` are stripped from the view.
  - Mapped command expansion reads only the task text.
  - `/plugin:command` stays first when a handoff is added.
  - `pluginMode` needs both the version and `--plugin-dir`; the agent note shows only while a plugin is checked.
- [x] Phase 4 review-fix live check (not CI), 2026-12-09, Claude Code **2.1.337**. Isolated OEP data folder and empty Claude config folder under `.phase0/tmp`, no credentials. Script: `.phase0/tmp/live-fixes.ts` (not committed).
  - First, a raw plugin without OEP code confirmed the findings: the server ran in the work folder, `${OEP_LIVE_CANARY}` was expanded in arguments, and there is no escape.
  - Then through OEP's registry, bindings, `stageClaudePlugins` and `cliArgs`, `system/init` listed Skills `synthetic-notes:hello`/`summarize`, command `synthetic-notes:hello`, agent `synthetic-notes:reviewer`, and MCP `plugin:synthetic-notes:echo` connected with tool `mcp__plugin_synthetic-notes_echo__echo`.
  - A probe plugin's `node -e "require('synthetic-mcp-module')"` and `python -m mcp_server_x` did not run the modules planted in the work folder, with `PYTHONPATH`/`NODE_PATH` pointing there.
  - Its report server ran in the stored copy with `PYTHONSAFEPATH=1`, and without the canary, `PYTHONPATH`, `NODE_PATH` or `NODE_OPTIONS`.
  - Its servers with `${OEP_LIVE_CANARY}` in an argument or address were paused (`variable`), and no `.mcp.json` contained `${` or the canary.
  - Not checked live: a model tool call (no login in the isolated config; the phase 4 live check above covered it).
- [ ] Phase 4 follow-ups: show a delegation's plugin report (mapped mode, paused servers) in the delegation view (the run records it; only chat turns show it now); switch helper plugin MCP calls to the helper MCP broker when it lands, which brings folder grants, `appliesToProjects` and audit; the Cursor helper can reuse `stageClaudePlugins` and the trust, refusal and secret rules for its own `--plugin-dir` (DECISIONS 2026-12-09 「Cursor loads plugins the same way as Claude Code」); Codex done in phase 5 (see below); Gemini/Antigravity still to get the mapped Skills and MCP servers.
- [x] Phase 3b, plugin agents as sub-agents on Gateway agents (branch `t3/phase-3b-plugin-subagents-gateway`, not pushed, 2026-12-09). See DECISIONS 2026-12-09 「Plugin agents as sub-agents on Gateway agents (phase 3b)」.
  - New tool `oep_run_plugin_agent {agent, task}` on paired web turns of Gateway agents. It lists only the plugin agents enabled for that agent, each with its name and description.
  - The sub-agent runs inside the parent's tool call in a hidden child conversation (no sidebar entry), on the parent's model source.
  - Its record is in the new `subagent_runs` table (Web migration `048_subagent_runs.sql`). Leftover rows are closed at start.
  - It shows as a card 「外掛智能體 <plugin>:<agent>」 with its status, run view, reason and 停止子智能體.
  - It stops when:
    - the parent turn stops;
    - the card's Stop is used;
    - the plugin is disabled or changed;
    - the timeout (70 s) or the delegation budget is reached.
  - Template mapping:
    - the body becomes the instructions;
    - `tools`/`skills` only narrow the parent's live grants, re-checked every step;
    - `model`, `hooks`, `permissionMode`, `mcpServers` and `memory` are ignored.
  - Other limits:
    - no nesting;
    - reply capped at 12,000 characters;
    - OEP's file-writing tools, terminal, Python, delegation and secret entry are never given (a plugin MCP tool the template allows runs with its own server's file access; corrected 2026-12-09).
  - Reason codes in zh-TW and en.
  - Tests:
    - new `tests/contract/agent-plugin-subagents.test.ts` (6);
    - new `tests/e2e/agent-plugin-subagents.test.ts` (synthetic Gateway: run with narrowed tools and card, card Stop, parent Stop, another agent has no tool, disabling mid-run);
    - `test:e2e:agent-plugins` 58/58, `npm test` 1218/1219 (1 skipped), `test:plugins`, `test:e2e:project-orchestration`, `test:e2e:bi-plugin` 15/15 and `test:e2e:kb-sources` 5/5 pass; `test:e2e:delegation` 3/4, the same Telegram failure as on main (see the delegation item).
- [x] Phase 3b review follow-up (branch `t3/phase-3b-plugin-subagent-review-fixes`, not pushed, 2026-12-09). See DECISIONS 2026-12-09 「Phase 3b review follow-up」.
  - Sub-agents run only on the parent's Gateway model; a sub-agent turn off Gateway is refused (`subagent-gateway-only`).
  - Run view and Stop redact the task and the reply summary.
  - Without a `tools` list: no Workflow runs, no other server's custom MCP tools; browser and web-test tools follow their Skills. `tools` accepts only the plugin's own custom MCP tools.
  - Stopped at 70 s (or 6 s before the broker's 79 s budget), result back by 77 s even if the child has not unwound.
  - Verification: lint, typecheck, scan (0 hits), build pass; `test:e2e:agent-plugins` 68/68, `test:plugins` 29/29, `upgrade-allowlist` 30/30, `npm test` 1229/1230 (1 skipped, 0 failed). `test:e2e:delegation` not rerun (known Telegram failure, see the delegation item).
- [ ] Phase 3b follow-ups:
  - `oep_spawn_subagent` (general sub-agents) on the same runner (`apps/adapter/src/runs/subagents.ts`);
  - plugin agents in channel (Telegram) turns;
  - sub-agent file outputs and project-folder reads;
  - Codex (done in phase 5 as Codex roles; Claude Code already runs plugin agents natively, phase 4);
  - an e2e for Main running a plugin agent (only a custom agent is covered).
- [x] Phase 5, Codex helper (branch `t3/phase-5-codex-plugins`, not pushed, 2026-12-09). See DECISIONS 2026-12-09 「Plugins on the Codex helper (phase 5)」.
  - Skills of enabled plugins are staged into a reserved `.agents/skills` folder of the Codex edit area. It is replaced every turn and removed when no plugin remains; a junction there fails the run; Codex edits under it are ignored.
  - Plugin MCP servers run through `-c mcp_servers.<name>=…` lines that start OEP's launcher with `--env`. The spec and its secrets travel in one variable that only the launcher receives; it is kept out of shell commands. Trust by SHA-256, pausing and refusals are the same as phase 4. `~/.codex` is never written.
  - `/plugin:command` is expanded by OEP from the owner's text; the composer lists plugin commands for Codex turns.
  - Plugin agents become Codex roles (`-c agents.<role>.…` with a role file outside the edit area) from Codex 0.174.0; older versions get them as Skills. The role file restates the parent's sandbox, approval, network and folder rules.
  - Agent settings, plugin details and the conversation show the Codex mode. Hooks never run.
  - Checked offline against codex-cli 0.174.0 with `codex debug prompt-input`: Skills, the plugin MCP tool and the role were listed.
  - Tests: new `tests/contract/codex-helper-plugins.test.ts` (6, fake Codex CLI). Gates: lint, typecheck, scan (0 hits), build, both Applications pass; `test:e2e:agent-plugins` 68/68, `test:e2e:external-helpers` 44/44 + 9/9, `test:plugins` 29/29, `npm test` 1235/1236 (1 skipped, 0 failed).
- [ ] Phase 5 live checks (need a signed-in Codex; run on a test computer with an isolated OEP data folder):
  - a spawned plugin role follows its `developer_instructions` and stays inside `workspace-write` without network;
  - a shell command in the turn does not see `OEP_PLUGIN_MCP_TOKEN_*` or `OEP_HELP_MCP_TOKEN` (`shell_environment_policy.exclude`);
  - a plugin MCP tool call runs without an approval prompt under `--ask-for-approval never`;
  - the model uses a staged Skill and follows an expanded `/plugin:command`.
- [ ] Phase 5 follow-ups:
  - narrow a Codex role's tools to its template's `tools` list (today it gets the parent's tools);
  - keep the owner's own `~/.agents/skills` out of Codex runs (Codex loads it today, also without plugins);
  - ~~add the plugin `-c` keys (`agents.*`, `mcp_servers.*`, `shell_environment_policy`) to the Codex argument check~~ (done in the review follow-up below);
  - name Codex edits under `.agents` in a delegation's summary too (chat turns do since the review follow-up);
  - show a delegation's plugin report in the delegation view (also open from phase 4);
  - Cursor next: reuse `stageClaudePlugins`, `launcherSpecs`, `readPluginSecrets` and the launcher for its `--plugin-dir` (not the Codex mapping).
- [x] Phase 5 review follow-up (branch `t3/phase-5-codex-plugins-fixes`, rebased on `main`, not pushed, 2026-12-09). See DECISIONS 2026-12-09 「Phase 5 Codex review follow-up」.
  - Plugin Skills on Codex no longer carry Codex's own Skill metadata: no `agents/` folder (`agents/openai.yaml` can hide a Skill and make Codex install an MCP server), no dot files, no nested `SKILL.md`, no `openai.yaml`. Every Codex run passes `-c features.skill_mcp_dependency_install=false`.
  - A Codex chat turn names the edits Codex made under the reserved `.agents` folder (count and first ten paths, zh-TW and en); they are still not kept.
  - Codex MCP server keys and agent role names that collide get a short hash suffix instead of replacing or dropping one.
  - The agent settings explain an unknown Codex version instead of 「Codex（）早於 0.174.0」.
  - The Codex argument check also passes the plugin `-c` settings (server, role from 0.174.0, shell exclusion).
  - Tests: `tests/contract/codex-helper-plugins.test.ts` 6 → 11. Gates: lint, typecheck, scan (0 hits), build, both Applications pass; `test:e2e:agent-plugins` 68/68, `test:e2e:external-helpers` 44/44 + 9/9, `test:plugins` 29/29, `npm test` 1240/1241 (1 skipped, 0 failed). Checked against codex-cli 0.174.0 offline (scratch `CODEX_HOME`): the new settings load, and `agents/openai.yaml` and nested `SKILL.md` behave as described.
- [ ] Phase 3 follow-ups: OAuth sign-in for a plugin's remote MCP server (v1 uses headers only); SSE remote servers; plugin variables for sandbox (non-folder) `oep_terminal` commands; plugin commands in the Telegram bot command menu (Telegram names cannot contain `:` or `-`; typing them already works).
- [ ] Failures that also happen on a clean main `21f4e2f` (checked 2026-12-08 while verifying phase 3): `tests/e2e/custom-mcp.ts` sees undici's 598 s keep-alive timer (the 10-minute workbench keep-alive from 2026-12-04 minus 2 s) as a turn deadline, so `test:e2e:mcp` stops at its first file; `tests/e2e/custom-mcp-probe.ts` reports 「無法確認測試程序已結束。」 instead of the credential error; `test:e2e:capabilities` fails 「imports Skills…」 (the 2026-12-04 guidance names a rejected granted Skill, which the test forbids) and 「generates editable Workflow drafts…」 (`workflow-sop-read`); `test:e2e:prompt-budget` is over budget (main 3,523, branch 3,506 tokens against 2,972).
- [ ] Live check of phase 3 on a disposable install: install a real plugin with an npx or uvx MCP server, enable it on one Gateway agent, use its Skill, MCP tool and a `/plugin:command`, save a sensitive setting, then turn it off and confirm the next turn lacks it.
- [ ] `startupFailure()` (`apps/launcher/src/web.ts`) turns "Existing OEP launcher" (runtime-job exit 23, per-account mutex) into a generic "check the data directory" message; say another OEP is running instead (found in the 2026-12-08 live check).
- [x] Antigravity settings no longer promise an automatic install: OEP cannot install it (Google's own installer), so a missing `agy` shows the manual-install guidance in the row, the sign-in dialog and on Enable. Browser test covers both languages (owner report on 1.0.54, 2026-12-08).
- [ ] Isolated test installs (`OEP_DATA_DIR` and `LOCALAPPDATA` overridden) still read the real Windows Credential Manager entries. The 2026-12-08 acceptance run showed the owner's Telegram bot on the main agent, so an isolated OEP may poll the same bot as the installed one (unverified). Scope credential names per data root, or skip Telegram in isolated installs.
- [ ] 2026-12-08 plugin acceptance on isolated 1.0.54 (Run B, Claude Code): project 1/1; build partial (`project-folder-conflict` on new nested folders, passed after the folders were pre-created; helper cannot run info/validate/pack by design, so they were run in the Terminal tab); install from file passed (SHA-256 matched through the API, preview shows none); run failed (`isolation-unavailable` from non-default LOCALAPPDATA/TEMP). Run A (Gateway) not run: the local Gateway was not running. Fixes delegated.
- [x] 2026-12-08 plugin acceptance Run A (Gateway agent, `claude-sonnet-5` alias, which this gateway maps to an upstream GPT model) on isolated 1.0.54: 3 of 4 passed. The agent ran info, template copy, validate and pack itself through `oep_terminal` in one 48.5 s turn and replied in Chinese. Install passed with a matching SHA-256 (pack output, Get-FileHash and install record). Run failed with the known `isolation-unavailable`, fixed on main in `af90a57`. Re-run both runs on the next build.
- [ ] Isolated installs connect to the owner's real Telegram bot. Run A confirmed this, so it is no longer unverified. Stopped by unassigning the bot in the isolated install. Settings also write the Gateway to fixed Credential Manager names (`OEP/Gateway/*`), so isolated runs must pass the Gateway through environment variables only.

## 2026-12-08 Knowledge-Base Application owner requests

[Decisions](DECISIONS.md#2026-12-08--knowledge-base-application-owner-requests) · [Proposal](design/PROPOSAL_KB_SOURCES_OWNER_REQUESTS.md)

- [x] 1. Source block at the top of the page.
- [x] 2a. Conversion Skill template ZIP, one entry convention, readable script errors, save-default hint.
- [x] 3. Helper extraction (12 chunks per run, same verbatim validation, provider shown; confidential allowed).
- [x] 2b. Author conversion Skills by chat in the domain project.
- [x] 4. HTML attachments on cards and Dashboard (display only, images localized, published within 2/16 MiB, manual upload and from HTML source). Branch `t3/kb-html-attachments`; [implementation choices](DECISIONS.md#2026-12-08--html-attachments-implementation-choices-item-4).
  - [ ] Live check with the owner's real pages and a real Knowledge Server (not run; synthetic fixtures only).
  - [x] Review follow-up on `t3/kb-html-attachments-fixes`: pushes keep remote pages unless this computer changed them, explicit remove-all, edition pushed first, credential check when attaching, subscribers stay live when pages cannot be fetched, server limits on attachment branches, picture/CSS/protocol-relative images, exact size count, deleted cards and categories left out. [Follow-up](DECISIONS.md#2026-12-09--html-attachments-review-follow-up)
  - [ ] Copy remote attachment pages into the draft when pulling, before the first push from a computer (today this happens after its first push).
  - [ ] Browser check of a category deleted in a draft (the e2e plants the rows directly; a ChangeSet draft's rule has no test of its own).
- [ ] Add the second half of the Applications transitional notice, which points to the new 能力 → 外掛 tab, now that phase 2 has merged.

Branch `t3/kb-sources-owner-requests` (items 1, 2a, 3, 2b), choices in [DECISIONS](DECISIONS.md#2026-12-08--knowledge-base-application-owner-requests-implementation-choices-items-1-2a-3-2b). Application `oep.kb-sources` 1.1.0, worker 1.6.0; `oep.bi-knowledge` 1.8.0, worker 1.6.0 (same Python payload, no template). Still to check on a real computer: a Claude Code, Codex or Cursor agent running 助理擷取 on a real document, and the template download through the Electron shell's download handling.
- [ ] `chat-turn-routing`, `host-grants` and `local-references` fail in `npm test` on a clean `main` in delegate worktrees (2026-12-09). Probably caused by the worktree path environment (unverified). Find out whether this is a worktree-location artefact or a real regression.
- [ ] Plugin MCP launcher: the program's SHA-256 is checked and then the program is started by path, which leaves a small check-then-run gap. It matters only if someone can replace the trusted program between the two steps. Consider holding the file open, or comparing the file identity, while starting it.
- [ ] Cursor plugin live check (2026-12-09, on a second test computer; OEP's own computer has no signed-in Cursor). Cursor Agent 2026.12.01 has `--plugin-dir <path>` ("Load a local plugin directory", repeatable) and a `plugin marketplace` subcommand, but no `plugin list`. `mcp list` reads only `.cursor/mcp.json` and `~/.cursor/mcp.json` and did not show the probe plugin's `.mcp.json` with or without `.cursor-plugin/plugin.json`, so it cannot tell whether `--plugin-dir` loads plugin MCP. Every prompt run stopped at the account's monthly usage limit, so Skills, commands, MCP and agents from a `.claude-plugin` directory are still unverified. Rerun the probe script (Skill, `/probe`, `/oep-probe:probe`, MCP `probe_echo`, `probe-agent`; first `.claude-plugin` only, then with `.cursor-plugin`) once the account has usage again. Rerun on 2026-12-09 through a T3 Code delegate on the linked test computer: Cursor signed in, all 10 runs stopped at the same monthly usage limit; the flags `-p --output-format text --trust --workspace --plugin-dir --approve-mcps` were accepted without a flag error.

## 2026-12-09 · Knowledge-Base builder top row (owner feedback on 1.0.55)

Branch `t3/kb-top-row-layout`, choices in [DECISIONS](DECISIONS.md#2026-12-09--knowledge-base-builder-source-type-knowledge-base-and-domain-in-one-top-row-owner-feedback-on-1055). Knowledge-Base Application 1.1.1 (worker 1.6.0 unchanged); BI Knowledge 1.8.0 unchanged.

- [x] One row of 知識庫來源類型, 知識庫, 知識庫領域 at the top of 建立知識庫; stacks on narrow screens.
- [x] 來源類型 removed from the 「來源」 fieldset; its fields follow the top-row type.
- [x] The top-row type filters the 知識庫 list (`sourceKind` in the builder choices); templates and unbound knowledge bases stay listed.
- [x] e2e: visible order at 390 px and 1440 px, no type select in the fieldset, filtering.
- [ ] Owner: check the new top row in the desktop app after the next build (needs this OEP change; Knowledge-Base 1.1.1).

## 2026-12-09 · Release 1.0.55

- [x] Built from main `5d46098` (not pushed, not tagged, not published). Includes since 1.0.54: Knowledge-Base Application 1.1.0 (owner requests 1, 2a, 2b, 3, 4), the Applications rename (`.oepapp`, `.oepplugin` still installs), Claude Code-format plugins per agent (phases 2, 3, 3b, 4, 5 with their review fixes), the Telegram Main delegation fix and the 1.0.54 live-check fixes. Release note: [1.0.55](releases/1.0.55.md).
- [x] Gates on main `5d46098`, each with a fresh `OEP_DATA_DIR` outside the repository and `ELECTRON_RUN_AS_NODE` unset: lint (1170 files), typecheck, scan (0 hits in 2086 files), build, both Applications 9/9 each, desktop 73/73, contracts 1242/1243 (1 skipped, 0 failed), llm-gateway 84/85 (1 opt-in skip), kb-server 19/19, kb-live 17/17, compliance 4/4, e2e bi 15/15, kb-sources 5/5, external helpers 44/44 + install 9/9, company workflows 8/8, project panel 6/6, gateway catalog 2/2, project orchestration 1/1, delegation 4/4, agent plugins 68/68, `test:plugins` 29/29 (includes application upgrade 1.0.54 `6be9370` → 1.0.55 and rollback), determinism (desktop) 1/1, packaged upgrade 9/9 and isolated install 1/1 against the 1.0.55 desktop ZIP. Known failure, also on 1.0.52–1.0.54: prompt budget (system 3477 estimated tokens, budget 2972).
- [x] Test-environment notes from this run (no code change): a data folder under the long session scratch path made `kb-server.test.ts` fail with Git "Filename too long", and a data folder at the root of C: made project orchestration fail with `python-isolation-unavailable`; both passed with a short folder under `%TEMP%`. The first full contract runs also had one-off failures (`local-api` SSE heartbeat, `agent-terminal` EPERM on cleanup) that passed alone and in the final full run.
- [x] Artifacts in `dist/` (1.0.54 files kept; `SHA256SUMS` appended):
  - `OEP-1.0.55-windows-x64-desktop-setup.exe` — 472,807,516 bytes, SHA-256 `722d4e0213847a7c6c6885102d59540780c380df922250de4329792625081e36`, unsigned;
  - `OEP-1.0.55-windows-x64-desktop-company-setup.exe` — 472,807,718 bytes, SHA-256 `bff06748c02531c346a820550117e3859e73d8b22666b2b96f163ad41872ba8f` (internal distribution only; built with `--company-config` and the company gateway file outside the repository, as for 1.0.54);
  - `OEP-1.0.55-windows-x64-desktop.zip` — 915,244,327 bytes, SHA-256 `ab1db5470c031fdf807bd1fa09d2f44382aa196d23f99e1ee50846963532838d`; `OEP-1.0.55-windows-x64-desktop.build.json`; 128 binaries, all allowlisted;
  - `plugins/Knowledge-Base.oepapp` (1.1.0) — 106,448 bytes, SHA-256 `4370bd289d9c76d1d49d9a40d17587fefaf9932fc750eab1a3360c08b5f2fe77`;
  - `plugins/BI-Knowledge.oepapp` (1.8.0) — 105,276 bytes, SHA-256 `825535c8d97293c16be584ae8e1bac11b267bce6438f7a3543c10596e538652c`.
- [ ] Owner: publish the public setup, `Knowledge-Base.oepapp` and `BI-Knowledge.oepapp` with `SHA256SUMS` to the share, archive 1.0.54, and keep the company setup with the internal company material (not done in this run).
- [ ] Owner live checks after installing 1.0.55:
  - upgrade from 1.0.54 with BI and KB installed, open both, install a `.oepapp` and an old `.oepplugin`;
  - Knowledge-Base 1.1.0: source block on top, template ZIP download in the desktop app, a conversion Skill import, 助理擷取 with Claude Code, Codex or Cursor on a real document, an HTML attachment on a card and the Dashboard with a real Knowledge Server;
  - KB sign-in with Marketplace 0.1.2 (still open from 1.0.54);
  - 能力 → 外掛: install a real plugin, enable it on one Gateway agent, use its Skill, MCP tool, `/plugin:command` and a plugin agent; then on the Claude Code helper and a signed-in Codex helper (phase 5 live checks above);
  - Telegram Main delegates to a specialist;
  - a project marked confidential refuses external helpers.
- [ ] Project-local Skills (owner decision 2026-12-09, DECISIONS "Project-local Skills for project orchestrators"): `<project>/.oep/skills/`, for the project orchestrator and its sub-agents on Gateway and external helpers; settings-page list; with project orchestrators phase 3. Fix with it: give an agent's enabled library Skills to its external helpers; keep Codex from loading `~/.agents/skills`; check Cursor and Gemini Skill discovery.

## 2026-12-09 · Project orchestrators and sub-agents (owner decision, proposal accepted)

Design: [PROPOSAL_PROJECT_ORCHESTRATORS.md](design/PROPOSAL_PROJECT_ORCHESTRATORS.md); owner answers and phase choices in [DECISIONS](DECISIONS.md#2026-12-09--project-orchestrators-owner-answers-to-the-proposal-questions). Phases 1–3 may ship together; phase 4 may follow.

- [x] **Phase 1 · Kinds and lists** (branch `t3/project-orchestrators-phase-1`, [choices](DECISIONS.md#2026-12-09--project-orchestrators-phase-1-kinds-and-lists-implementation-choices)): Web migration 049 (empty `agent_kind_choices`), `agentKind` rule, `kind` in the agent API, `webV49Empty` reconciliation and allowlist, Assistant list without project orchestrators, one row per project under Projects, Main's delegation list and target check exclude project orchestrators, one-time upgrade notice (no Split).
  - Gates: lint, typecheck, scan, build, both Applications; upgrade allowlist 32/32; project orchestration 1/1; delegation 4/4; agent plugins 68/68; application upgrade 1/1; browser list split 3/3, project archive 6/6, assistant project 1/1; `npm test` 1250/1251 (1 skipped, 0 failed).
  - [ ] Owner check after the next release: an install with a folder-bound assistant shows it only under Projects, the notice appears once, Main no longer lists it as a delegation target.
- [ ] **Phase 2 · Sub-agents only**: refuse named targets from project orchestrators, `oep_spawn_subagent` / `oep_subagent_result` over the delegation and plugin-agent backends, card relabel 「子智能體 · …」, guidance and help text, prompt budget for a folder-bound orchestrator's plain turn.
- [ ] **Phase 3 · Project UI**: project settings page (basic, model, abilities, sub-agents, Telegram, project folder, memory), the project dialog always creates the orchestrator (writes `project`), the wizard drops its folder step (writes `bot`), Split, Main handover banner, unbind = archive, i18n, `GUI_LAYOUT.md` and help topics.
- [ ] **Phase 4 · Telegram**: channel-store focus table (empty on upgrade), `/project` `/main` `/where`, per-project conversation keys, read-only project reads, sandbox commands, sub-agents, remote staging, labelled replies, confidential projects chat only, e2e.
- [ ] **Phase 5 · Optional**: Gateway sub-agents (companion table to `subagent_runs`); sub-agent presets only if the owner asks.

## 2026-12-09 · Copy text from the project terminal

- [x] Owner request on 1.0.55: the 終端機 tab's text can be copied (branch `t3/terminal-copy`, [decision](DECISIONS.md#2026-12-09--copying-text-from-the-project-terminal)). Ctrl+Shift+C, Ctrl+C with a selection (without one it still interrupts), right-click 複製 / 全選 / 複製全部, and a 複製全部 button with 「已複製」 and a refused-clipboard message; plain text without colour codes. Browser test `tests/e2e/terminal-copy-browser.test.ts`.
  - [ ] Owner check in the installed desktop app after the next release: select and copy with Ctrl+C and right-click, 複製全部 into a problem report.

## 2026-12-09 · Conversation delete froze the window (1.0.55 field report)

- [x] **Delete question visible on every page** (branch `t3/fix-delete-conversation-freeze`, [cause and fix](DECISIONS.md#2026-12-09--deleting-a-conversation-froze-the-window-1055-field-report)): `#remove-session-card` moved out of `#chat-view`, so deleting from the sidebar while settings, schedules or another page is open no longer opens an invisible modal dialog that blocks the window; the answer is taken from the clicked button or Esc, so a late `close` event no longer answers the next question. New browser e2e `tests/e2e/delete-session-browser.test.ts`.
  - [ ] Owner check after the next release: delete a conversation from the sidebar while settings is open; the question appears and the window stays usable.

## 2026-12-09 · Release 1.0.56

- [x] Built from main `6ea779d` (not pushed, not tagged, not published). Includes since 1.0.55: the conversation delete freeze fix (delete question outside the chat page; a refused delete keeps its error on screen, `6ea779d`), copying text from the project terminal, Knowledge-Base Application 1.1.1 (top row 來源類型 → 知識庫 → 領域), the calmer OpenCode busy notice, project orchestrators phase 1 and attachment-upload diagnostics. Release note: [1.0.56](releases/1.0.56.md).
- [x] The previous 1.0.56 attempt stopped on a flaky `tests/e2e/delete-session-browser.test.ts` (8 of 12 runs failed). After `6ea779d` it passed 10/10 alone before any other gate, and again in the gate run.
- [x] Gates on main `6ea779d`, each with a fresh `OEP_DATA_DIR` under `%TEMP%\o56r` and `ELECTRON_RUN_AS_NODE` unset: lint (1177 files), typecheck, scan (0 hits in 2095 files), build, both Applications 9/9 each, desktop 73/73, `npm test` 1251/1252 (1 skipped, 0 failed), llm-gateway 84/85 (1 opt-in skip), kb-server 19/19, kb-live 17/17, compliance 4/4, e2e bi 15/15, kb-sources 5/5, knowledge 49/49, external helpers 44/44 + install/command/attachment 10/10, company workflows 8/8, project panel 6/6, gateway catalog 2/2, project orchestration 1/1, delegation 4/4, agent plugins 68/68, `test:plugins` 29/29 (includes application upgrade 1.0.55 `5d46098` → 1.0.56 and rollback), terminal copy 6/6, project orchestrator list 3/3, project attachment upload 1/1, delete session 1/1, determinism (desktop) 1/1, packaged upgrade 9/9 and isolated install 1/1 against the 1.0.56 desktop ZIP.
- [x] Known non-blocking failures (also on unchanged main): prompt budget (system 3468 estimated tokens, budget 2972); `web-browser.test.ts` line 423, English "Gateway" in `#session-gateway-reason`.
- [x] Test-environment note (no code change): the first packaged upgrade (3/4) and isolated install (0/1) runs were refused by the maintenance guard ("偵測到其他 OEP 啟動程式" / "偵測到正在執行的 OEP 或 OpenCode") because another session on this computer was running OEP e2e tests at the same time; the guard counts any `opencode.exe` or OEP launcher process on the machine. Rerun with no such process: 9/9 and 1/1.
- [x] Artifacts in `dist/` (1.0.55 files kept; `SHA256SUMS` appended):
  - `OEP-1.0.56-windows-x64-desktop-setup.exe` — 472,807,053 bytes, SHA-256 `c9708029d3ffa938aea6cbec5cfaa579e78d0f9052388533cca443dd977dabd4`, unsigned;
  - `OEP-1.0.56-windows-x64-desktop-company-setup.exe` — 472,807,252 bytes, SHA-256 `862c58fb7b79372c2732a4ca83565b2c7753dd3a727f7cd8345039c2cd8e8faa` (internal distribution only; built with `--company-config` and the company gateway file outside the repository, as for 1.0.55);
  - `OEP-1.0.56-windows-x64-desktop.zip` — 915,269,993 bytes, SHA-256 `46de5ffaea43358a11fd772e835c74943c6f50d75531c82e8346823c9b450aae`; `OEP-1.0.56-windows-x64-desktop.build.json`;
  - `plugins/Knowledge-Base.oepapp` (1.1.1) — 106,448 bytes, SHA-256 `0754a39cf0cef7500a5de2d92a21e131e982c136eb57712bc565d4c1e097de32`;
  - `plugins/BI-Knowledge.oepapp` (1.8.0, unchanged, same bytes as 1.0.55) — 105,276 bytes, SHA-256 `825535c8d97293c16be584ae8e1bac11b267bce6438f7a3543c10596e538652c`.
- [ ] Owner: publish the public setup, `Knowledge-Base.oepapp` and `BI-Knowledge.oepapp` with `SHA256SUMS` to the share, archive 1.0.55, and keep the company setup with the internal company material (not done in this run).
- [ ] Owner live checks after installing 1.0.56:
  - delete a conversation from the sidebar while the 設定 page is open: the question appears and the window stays usable; delete one while a reply is running: the refusal message stays on screen;
  - 終端機 tab: select and copy with Ctrl+C and right-click, 複製全部 into a problem report;
  - Knowledge-Base 1.1.1: top row 知識庫來源類型 → 知識庫 → 知識庫領域, the 知識庫 list follows the type, the 來源 block shows that type's fields;
  - paste a screenshot into a project conversation; if it still fails, export a support bundle from Doctor (診斷) and send it back;
  - project orchestrators listed under 專案 (not under 智能體), the one-time notice, Main no longer delegates to them.
- [x] 2026-12-09 company test PC upgrade 1.0.55 → 1.0.56 (owner-approved, done by a remote agent): installer and Knowledge-Base 1.1.1 hashes matched (the first copy of the `.oepapp` was an older 13:01 build and was replaced). Upgrade log 「已升級至 1.0.56。資料比對通過」, exit 0, no UAC prompt; the sidebar was identical before and after (457 entries); the main assistant answered through the company Gateway. Evidence stays on the company test PC in `Downloads\oep-1.0.56-acceptance\`.
  - PASS: delete freeze (dialog with 設定 open; the refusal stays visible 8 s while a reply runs), terminal copy (Ctrl+C, right-click, 複製全部 checked with Get-Clipboard), project screenshot paste (uploaded, agent described the image), project orchestrators (all 12 under 專案, notice shown once).
  - PARTIAL: Knowledge-Base top row and fieldset are right, but the 知識庫 list showed only the 文件筆記 template for every type. This matches the 2026-12-09 design (bound knowledge bases of that type plus templates and unbound ones) if the company test PC has no source-bound knowledge bases; not confirmed on the machine.
  - BLOCKED: Application acceptance. The installed OEP has no plugin SDK (the help says it is a separate source checkout needing `npm ci` and Node 24), so the agent could not run `info`/`validate`/`pack`. Throwaway project `accept156` is archived for a rerun.
- [ ] Follow-ups from the company test PC run:
  - done 2026-12-09 (branch `t3/bundled-app-sdk`): the owner chose to bundle the Application SDK; see "Bundled Application SDK" below;
  - done 2026-12-09 (same branch): paths inside the project stay usable in text an assistant receives;
  - done 2026-12-09 (same branch): a refused delete clears the earlier 「已刪除會話。」 note;
  - the installer's `/?` opens the wizard instead of listing options; setup log has a harmless `gateway preflight worker failed` line.

## 2026-12-09 · Resizable divider above the composer and terminal

- [x] Colleague request on 1.0.55: drag the line between the transcript and the 「AI 對話 / 終端機」 area up or down (branch `t3/resizable-composer`, [decision](DECISIONS.md#2026-12-09--resizable-divider-between-the-transcript-and-the-composer-or-terminal-colleague-request-on-1055)). Mouse, touch and pen; arrows, PageUp/PageDown, Home/End; Enter or double-click restore the default; remembered per viewer; the terminal refits. Hidden on narrow screens (≤ 800 px wide or ≤ 500 px tall). Browser test `tests/e2e/composer-splitter-browser.test.ts`.
  - [ ] Owner check in the installed desktop app after the next release: drag the divider in a project conversation, switch to 終端機, restart OEP and see the height kept.

## 2026-12-09 · Project orchestrator continues after its sub-agents (1.0.55 field report)

- [x] **Auto-continue and permission requests on the card** (branch `t3/orchestrator-auto-continue`,
  [rules](DECISIONS.md#2026-12-09--project-orchestrators-continue-by-themselves-when-their-sub-agents-finish)).
  - When all delegations of an answered project-orchestrator turn have settled, OEP starts the next turn by itself,
    labelled 「子智能體已完成，繼續處理」.
  - A helper's path request shows with Allow and Deny on the delegation card in the orchestrator's chat and in the
    attention list. Allow continues the same helper, and the orchestrator resumes after it finishes.
  - Stop wins. Each result starts at most one continuation.
  - New e2e `tests/e2e/orchestrator-continuation.test.ts`; new contract tests `tests/contract/orchestrator-continuation.test.ts`.
  - Gates:
    - lint, typecheck and build pass; scan finds 0 hits in 2,097 files.
    - project orchestration 2/2, delegation 4/4, external helpers 44/44 + 10/10, agent plugins 68/68.
    - `npm test`: 1,254 of 1,255 pass, 1 skipped.
    - prompt budget: the plain Main turn's system part is 3,459 estimated tokens against a budget of 2,972. It is the same
      on unchanged `main` `233f495`, so this overrun is older than this work.
  - [x] Review follow-up (2026-12-09, branch `t3/orchestrator-auto-continue-fixes` on top of `b0afdd9`,
    [addendum](DECISIONS.md#2026-12-09--project-orchestrators-continue-by-themselves-when-their-sub-agents-finish)):
    - a queued delegation the owner stopped counts as an owner stop;
    - a continuation gets every result it marks as delivered, not only six;
    - the check runs again after a late turn outcome, a drain, a model change, and once at startup;
    - an owner turn accepted meanwhile goes first;
    - conversation delete forgets the pairing, card answers are refused while the assistant stops, and older
      continuations show the label.
    - Gates: lint (1,179 files), typecheck and build pass. Contract `orchestrator-continuation` 8/8. Project
      orchestration 2/2, delegation 4/4, external helpers 44/44 + 10/10. `npm test`: 1,257 of 1,260 pass, 1 skipped,
      2 failed. The 2 failures pass when rerun alone (`agent-terminal` 9/9: an `EPERM` while deleting its temp folder;
      `chat-workflow-preview` 1/1, the known flaky one). The prompt-budget test passed in this run.
  - [ ] Owner check after the next release: a project assistant delegates to Claude Code and Codex. The chat continues by
    itself once both finish. A helper's 「要讀取…」 request can be answered on the card without opening the helper.

## 2026-12-09 · Bundled Application SDK and two 1.0.56 field fixes (branch `t3/bundled-app-sdk`)

- [x] **Bundled Application SDK** (owner decision, [rules](DECISIONS.md#2026-12-09--bundle-the-application-sdk-inside-oep-owner-decision)).
  Every release ships `sdk/oep-app.mjs`, `sdk/bin/oep-app.cmd` and `sdk/templates/hello`; sources in `apps/app-sdk/`.
  `oep-app info | new hello <folder> | validate <folder> | pack <folder>` runs on OEP.exe, with no checkout, `npm ci`
  or Node.js. Agents run it with `oep_terminal` (`cwd: "folder"`, program `oep-app`); the 終端機 tab has it on PATH.
  The help topic `application-development` (en, zh-TW) and the `oep_terminal` description name it. Size: setup
  +81,279 bytes, ZIP +264,023 bytes against the same 1.0.57 build of `3feb125`.
- [x] **Paths inside the project stay usable** in sub-agent results and handoffs given to a model; tool cards still
  mask them ([decision](DECISIONS.md#2026-12-09--paths-inside-the-project-stay-usable-in-text-an-assistant-receives-1056-field-report)).
- [x] **A refused delete clears the earlier 「已刪除會話。」 note** under the composer.
- [x] Gates (each with a fresh `OEP_DATA_DIR` under `%TEMP%`, `ELECTRON_RUN_AS_NODE` unset): lint (1186 files),
  typecheck, scan (0 hits in 2107 files), build, both Applications 9/9 each (same SHA-256 as 1.0.56),
  `test:plugins` 30/30 (with the new `app-sdk-bundled`), `test:e2e:agent-plugins` 68/68, delete session 1/1, `npm test`
  1260/1261 (1 skipped, 0 failed). Against this branch's 1.0.57 desktop ZIP: isolated install 1/1 (checks the SDK
  files), packaged upgrade and rollback 9/9. By hand: the extracted desktop ZIP ran info, new, validate and pack on
  the real OEP.exe with only System32 on PATH, and the release folder was unchanged.
- [x] Not in the gate list, failing the same way on unchanged main `3feb125` in this worktree: two
  `tests/e2e/capabilities.test.ts` cases (SOP to Workflow draft `workflow-sop-read`; Skill and Workflow import times
  out). Its Hello Application case, which uses the moved template, passes.
- [ ] Owner check after the next release, on a normally installed OEP: in a project, an agent runs `oep-app info`,
  `oep-app new hello my-app`, `validate` and `pack` through `oep_terminal`; install the `.oepapp` from
  能力 → 應用程式 → 從檔案安裝 and run 「執行問候範例」.
- [ ] Follow-up: the OEP-plugin repository's docs and Skill still describe the separate checkout; point them at the
  bundled `oep-app` (separate repository, owner pushes).
- [x] **Review follow-up** (branch `t3/bundled-app-sdk-redaction-fixes`, from `d71f75e`; decisions in the addenda of
  both entries above):
  - privacy: a quoted or backticked match that only starts inside a usable root is masked whole; `.`/`..` names never
    count as inside; usable roots are those of the conversation the text goes to (its project folders, its assistant's
    bound folder, the SDK), with delegated and sub-agent conversations using their parent's; no roots means mask all;
  - SDK: `sdk/bin/oep-app` POSIX shim for Git Bash; the installation refusal covers the `OEP\` install root and sibling
    versions; `withAppSdkPath` moves an existing entry to the front; the bundle check also covers `require("x")` and
    dynamic `import("x")`; help (en, zh-TW) names the Git Bash shim, the cmd current-folder shadowing and what is
    actually refused.
  - Gates (fresh `OEP_DATA_DIR` per run under `%TEMP%`, `ELECTRON_RUN_AS_NODE` unset): lint (1186 files), typecheck,
    scan (0 hits in 2108 files), build, `local-path-redaction` 20/20, `test:plugins` 30/30 (Git Bash shim run included),
    `test:e2e:agent-plugins` 68/68, `test:e2e:delegation` 4/4, `test:e2e:project-orchestration` 2/2, delete session 1/1,
    `npm test` 1263/1264 (1 skipped, 0 failed). Not run: `tests/e2e/install.test.ts` (needs a built desktop ZIP); it
    now also expects `sdk/bin/oep-app`.

## 2026-12-09 · Release 1.0.57

- [x] Built from main `1a5241a` (not pushed, not tagged, not published). Includes since 1.0.56 (main after `3feb125`): the resizable divider between the transcript and the composer, project orchestrators continuing by themselves after their sub-agents settle and sub-agent path requests answered on the card (with the review fixes), the bundled Application SDK (`oep-app`: `sdk\` in the version folder, `oep-app.cmd`, the Git Bash shim and `templates\hello`), model-facing path redaction that keeps only the conversation's own project or the SDK folder, and a refused delete clearing the old 「已刪除會話。」 note. Release note: [1.0.57](releases/1.0.57.md).
- [x] Gates on main `1a5241a`, run one after another, each with a fresh `OEP_DATA_DIR` under `%TEMP%\o57\<gate>` and `ELECTRON_RUN_AS_NODE` unset: lint (1186 files), typecheck, scan (0 hits in 2108 files), build, both Applications 9/9 each, desktop 73/73, `npm test` 1262/1264 (1 skipped, 1 flaky failure, see below), llm-gateway 84/85 (1 opt-in skip), kb-server 19/19, kb-live 17/17, compliance 4/4, e2e bi 15/15, kb-sources 5/5, knowledge 49/49 (+ e2e knowledge 5/5), external helpers 44/44 + install/command/attachment 10/10, company workflows 8/8, project panel 6/6, gateway catalog 2/2, project orchestration 2/2 (with the orchestrator-continuation e2e), delegation 4/4, agent plugins 68/68, `test:plugins` 30/30 (includes `app-sdk-bundled` and application upgrade 1.0.56 `6ea779d` → 1.0.57 and rollback), terminal copy 6/6, project orchestrator list 3/3, project attachment upload 1/1, delete session 1/1, composer splitter 1/1, contract orchestrator-continuation 8/8, contract local-path-redaction 20/20, determinism (desktop) 1/1. Against the 1.0.57 desktop ZIP: isolated install 1/1 (checks the SDK files including the Git Bash shim), packaged upgrade and rollback 9/9.
- [x] Flaky: in `npm test`, `tests/contract/agent-terminal.test.ts` ("a folder terminal releases the writer only after its detached child is gone") failed with `EPERM` while deleting its temp folder under `.phase0\tmp`; rerun alone 9/9 (same as seen for 1.0.55 and the orchestrator branch).
- [x] Known non-blocking failures (also on 1.0.56): prompt budget (system 3468 estimated tokens, budget 2972); `web-browser.test.ts` line 423, English "Gateway" in `#session-gateway-reason`. Not run: `capabilities.test.ts` (not in the 1.0.56 gate list; 2 cases also fail on main).
- [x] Test-environment note: a first gate run was discarded because the runner script passed one literal shared folder (`o57$name`) as `OEP_DATA_DIR` instead of a fresh one per gate; the `$` broke one agent-plugins quoting assertion. All gates above are from the corrected rerun. No maintenance-guard refusals this time.
- [x] Manual SDK smoke test: the desktop ZIP extracted to `%TEMP%\...\OEP\1.0.57`, PATH reduced to System32 plus `sdk\bin`, in a separate temp project folder: `oep-app info` (SDK 1.0.57), `new hello my-app`, `validate my-app` (example.hello 1.0.0, 4 payload files) and `pack my-app` all exit 0 on the bundled OEP.exe; `dist\example.hello-1.0.0-unsigned-dev.oepapp` (3,229 bytes) appeared in the project folder; the release folder's 8,145 files were byte-identical before and after. Temp folders removed.
- [x] Artifacts in `dist/` (1.0.56 files kept; `SHA256SUMS` appended for the public setup and the ZIP):
  - `OEP-1.0.57-windows-x64-desktop-setup.exe` — 472,909,375 bytes, SHA-256 `30f2475a1e1958f977d747073ecb00061135bdc8e51f924c286c4f9519a33b09`, unsigned;
  - `OEP-1.0.57-windows-x64-desktop-company-setup.exe` — 472,909,576 bytes, SHA-256 `42c6f7dad6e4373ba6bde15128ad7176dbaf21984555ada1ff257cea1358a880` (internal distribution only; built with `--company-config` and the company gateway file outside the repository, as for 1.0.56; "company config: present/valid");
  - `OEP-1.0.57-windows-x64-desktop.zip` — 915,582,775 bytes, SHA-256 `265b030ba2a3ae2ff42e5c3662bb68cf1a79379913a4224b3343620b75b4e087`; `OEP-1.0.57-windows-x64-desktop.build.json`; 128 binaries, all allowlisted;
  - `plugins/Knowledge-Base.oepapp` (1.1.1, unchanged, same bytes as 1.0.56) — 106,448 bytes, SHA-256 `0754a39cf0cef7500a5de2d92a21e131e982c136eb57712bc565d4c1e097de32`;
  - `plugins/BI-Knowledge.oepapp` (1.8.0, unchanged, same bytes as 1.0.56) — 105,276 bytes, SHA-256 `825535c8d97293c16be584ae8e1bac11b267bce6438f7a3543c10596e538652c`.
- [ ] Owner: publish the public setup, `Knowledge-Base.oepapp` and `BI-Knowledge.oepapp` with `SHA256SUMS` to the share, archive 1.0.56, and keep the company setup with the internal company material (not done in this run).
- [ ] Owner live checks after installing 1.0.57:
  - drag the divider between the transcript and the composer in a project conversation, switch to 終端機, restart OEP and see the height kept;
  - a project assistant delegates to Claude Code and Codex; the chat continues by itself (「子智能體已完成，繼續處理」) once both finish; a helper's 「要讀取…」 request is answered with Allow/Deny on the card;
  - delete a conversation while a reply is running: the refusal shows and no 「已刪除會話。」 note remains;
  - a sub-agent result that names a file inside the project still shows a usable path to the orchestrator; paths outside the project stay masked;
  - **Application acceptance on the company test PC (blocked on 1.0.56) with the bundled `oep-app`**: in the archived throwaway project `accept156` (or a new one), an agent runs `oep-app info`, `oep-app new hello my-app`, `oep-app validate my-app` and `oep-app pack my-app` through `oep_terminal`, without any source checkout, `npm ci` or Node.js; also once by hand in the 終端機 tab; install the `.oepapp` from 能力 → 應用程式 → 從檔案安裝 and run 「執行問候範例」; check that packing into the OEP install folder is refused.
- [x] 2026-12-10 company test PC upgrade 1.0.56 → 1.0.57 (owner-approved, remote agent): hash matched; setup log 「已升級至 1.0.57。資料比對通過」, exit 0, `UPGRADE OK`; sidebar identical before and after (139 sessions, 20 groups); main assistant answered. Evidence on the company test PC in `Downloads\oep-1.0.57-acceptance\`.
  - PASS Application acceptance with the bundled SDK: agent ran `oep-app info/new/validate/pack` through `oep_terminal` (all exit 0, "OEP Application SDK 1.0.57"), `oep-app info` in the 終端機 tab (PowerShell), install from file (dialog SHA-256 equal to Get-FileHash), greeting worked in zh-TW and en, pack into the install folder refused, absolute in-project paths unmasked and usable, uninstall.
  - PASS composer divider (height kept across 終端機 and reload, double-click reset); PASS delete toast cleared on a refused delete.
  - PARTIAL orchestrator auto-continue: 「子智能體已完成，繼續處理」 appeared by itself 4 times; Codex failed `external-cli-quota`, Cursor failed `external-cursor-project-windows` although listed 可用; the path-request card was not exercised.
- [ ] Follow-ups from the 1.0.57 company test PC run:
  - `oep_terminal` garbles non-ASCII output (上午 → mojibake; zh-TW manifest names) — likely the console code page; decode as UTF-8 / set `chcp 65001` or `[Console]::OutputEncoding`.
  - Claude Code helper results land in the project's staging area (編輯區); the orchestrator does not understand this and keeps sending it back to "write the file to the folder". Tell the orchestrator about staged changes (and how they get applied) in the result, or apply per the existing rules; its reply also shows the staging path as 〔路徑已遮蔽〕.
  - Cursor is reported 可用 but fails `external-cursor-project-windows` on Windows project work; align the availability check with what runs.
  - `oep-app pack --help` reports "Workspace file is missing…" (exit 1); give each command `--help`.
  - Event inbox header: the 更新收件狀態 button is stretched tall; the 能力 sidebar label wraps when a badge is shown.
  - Remote acceptance agent printed a local browser-pairing URL with its one-time fragment in its own tool output (session closed afterwards); acceptance briefs should forbid printing pairing URLs.


## 2026-12-10 · 「回報問題」 (Report an issue) to GitHub (branch `t3/issue-report`)

- [x] In-app report on `dragon0816/OpenCode-Engineer-Platform` ([decision](DECISIONS.md#2026-12-10--oep-issue-reports-to-github-and-an-issue-fixing-bot-owner-request), design in its addendum).
  Entry points: header ⋯ menu, 設定 → 關於, and a link in OEP 診斷. Bug / feature request, short description,
  model rewrite with template fallback, de-identified Doctor summary for bugs only, editable preview, 送出 as the
  person's own GitHub account (device flow), URL shown with an open-in-browser link, 我的回報 list (URL and time only),
  登出. Help topic `report-issue` (en, zh-TW). Screenshots are not attached (no image upload in GitHub's issue API).
- [ ] **Owner: create the GitHub OAuth App** (once): GitHub → Settings → Developer settings → OAuth Apps → New OAuth
  App (any homepage and callback URL, e.g. the repository URL) → tick **Enable Device Flow** → Register → copy the
  **Client ID** (public; no client secret needed) into `config/issue-report.json` (`clientId`) and rebuild the release.
  Until then the dialog shows `issue-report-not-configured`.
- [ ] Owner live check after that release: sign in with a GitHub account, file one bug and one feature request on the
  real repository, check the masking in the issue text, then 登出 (and revoke on GitHub → Settings → Applications if wanted).
- [ ] Follow-up (DECISIONS 2026-12-10, part 2): the issue-fixing bot that acts only on issues labelled `approved`.
- [x] Redaction hardening after the independent review (branch `t3/issue-report-fixes`, DECISIONS addendum
  "issue report redaction hardening"): honest warning-style review note; known local names wired (Gateway, built-in
  gateway upstream, knowledge bases and domains, projects, agents, Windows domain); host/account/secret probes masked;
  Doctor second layer by Doctor's allow-lists; token kept when `/user` fails; cancel drops the device code; fresh status;
  `issue-report-diagnostics-blocked`; only GitHub issue links listed. Contract and browser tests cover every probe.
- [ ] Owner live check (with the item above): file a test bug whose description names a customer, product, project and
  internal host, and confirm the preview masks what OEP knows and the warning asks to check the rest.

## 2026-12-09 · Knowledge-Base builder stage pages (owner request)

Branch `t3/kb-stage-pages`, choices in [DECISIONS](DECISIONS.md) 「Knowledge-Base builder: collapsible top row, 審核 and 發布 as stages, and stage pages」. OEP core only: Knowledge-Base Application stays 1.1.1 (package and worker unchanged); BI Knowledge 1.8.0 unchanged.

- [x] Collapsible top row (「收合 / 展開」, one-line summary, remembered per viewer, `aria-expanded`).
- [x] No 「來源」 button; the source fields are the top of stage 1 輸入與轉檔; hints updated (`kbSources.ready`, `kbSources.create-hint`).
- [x] 審核 and 發布 are stages 4 and 5; 自動執行 still stops after 基準測試.
- [x] 「管理領域…」 is the last item of the 知識庫領域 list; it opens the manager and never becomes a domain.
- [x] Stage 1 「檢視原始資料」: imported files and a read-only view (PDF, saved HTML copy, text; read text for other formats).
- [x] Stage 2 Markdown files to ingest, all checked, 全選 / 全不選, view per file; `bi.resume` `sources` (optional, no selection = all); `bi.status` `ingestSources`.
- [x] Stage 3 without the Dashboard preview and 「Dashboard 設定」; test results and the question list stay; 已發布 Dashboard 設定 stays in 審核.
- [x] Gates (`ELECTRON_RUN_AS_NODE` unset, fresh `OEP_DATA_DIR` under `%TEMP%` per suite): lint (1186 files), typecheck, scan (0 hits in 2108 files), build, both Application builds, `test:e2e:kb-sources` 6/6, `test:e2e:knowledge` 5/5, `test:e2e:bi-plugin` 15/15, `test:plugins` 30/30, `npm test` 1263/1264 (1 skipped, 0 failed).
- [ ] Owner: check the page in the desktop app after the next OEP build (no Application reinstall needed).

### 2026-12-10 · Review follow-up (branch `t3/kb-stage-pages-fixes`)

Details in the DECISIONS addendum 「review follow-up」 under the entry above. Every change gated on `multiSource`.

- [x] Stage 5 only opens the publish page; publishing stays on its own 「發布」 button (blocking item).
- [x] `bi.compareconversion` `sourceTruncated`; the raw-data view shows the cut-text note whenever text was cut.
- [x] BI Knowledge's comparison restored (no 200,000-character cap there; an error replaces the content).
- [x] Domains and collapsed summary redrawn after creating a knowledge base.
- [x] ArrowDown / ArrowRight / PageDown / End on the closed domain list stop before 「管理領域…」.
- [x] Stage 2 rows named by the converted Markdown file with the source below (zh-TW, en); note about 自動執行 and unchecked files.
- [x] Deleted files left out of `ingestSources`; deleted-only choice refused with `bi-ingest-sources-deleted`.
- [x] Extras: `sources` refusals tested (unknown, empty, over 2,000), unchecked files give no candidates, runtime ternary removed, panel comment fixed.
- [x] Gates (`ELECTRON_RUN_AS_NODE` unset, `OEP_DATA_DIR` under `%TEMP%`): lint (1186 files), typecheck, scan (0 hits in 2108 files), build, both Application builds, `test:e2e:kb-sources` 6/6, `test:e2e:knowledge` 5/5, `test:e2e:bi-plugin` 15/15, `test:plugins` 30/30, `npm test` 1264/1266 (1 skipped, 1 failed: `tests/contract/chat-workflow-preview.test.ts` times out in the full run, twice; it passes alone, and fails the same way on the base commit 82d051f, 1262/1264, so it predates this branch).
- [ ] Owner: check the page in the desktop app after the next OEP build (no Application reinstall needed).

## 2026-12-10 · Outlook mail and calendar (owner request, branch `t3/outlook-mail`)

- [x] Five typed tools for classic Outlook (search, read, calendar, reply draft, send) for the main assistant and
  Gateway assistants in desktop chat and Telegram; owner-turn and recipient rule; sent log without bodies; three
  switches in 設定 → 本機工作台; error codes in zh-TW and en; help topic `outlook-mail`. Tests: `npm run test:e2e:outlook`
  (fake driver, fake COM object model in zh-TW and en-US, chat test 「昨天誰寄信給我」).
  [Decision](DECISIONS.md#2026-12-10--outlook-mail-and-calendar-owner-request-branch-t3outlook-mail)
- [ ] **Owner live check on the company test PC:** close OEP, open classic Outlook, run
  `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts\windows\outlook-smoke.ps1` (read-only) from the
  source folder, then in a build with this branch ask 「昨天誰寄信給我」 and 「明天有什麼會議」, save one reply draft, and
  send one test mail to your own address.
- [ ] Follow-ups: Telegram is tested at contract level only (live check with the owner's bot); read-only Outlook in
  scheduled runs if the owner wants it; resolving name-only recipients from the address book.
- [x] Review follow-up (branch `t3/outlook-mail-fixes`): a reply the owner did not ask for is saved as a draft
  (`outlook-send-saved-as-draft`); Reply-To shown and guarded; each mailbox limited on its own; unread, subject and
  sender pushed into Restrict/DASL with safe quoting; `outlook-timeout` and `outlook-elevation`; routing without bare
  outlook/meeting; engaged tool groups stored per conversation; `folder: calendar` refused; help line on pasted
  addresses. [Addendum](DECISIONS.md#addendum-2026-12-10--review-follow-up-branch-t3outlook-mail-fixes)
- [ ] Owner live check (with the item above): 「整理一下今天的信」 must not send anything; 「回第二封說好」 sends; a
  search on a large Inbox with a sender returns without `outlook-timeout`.
- [x] Faster mail search (branch `t3/outlook-mail-search-speed`): `Folder.GetTable` with only the needed columns,
  snippet from the preview column instead of Body, Exchange senders from `PR_SENDER_SMTP_ADDRESS` with a cached
  `GetExchangeUser` fallback for kept rows only. Fake COM tests: 0 Body reads without a keyword, 1 lookup for 50 rows of
  a 1,500-item folder. [Addendum](DECISIONS.md#addendum-2026-12-10--faster-mail-search-branch-t3outlook-mail-search-speed)
- [x] Faster search review follow-up (branch `t3/outlook-search-fixes`): access refused or a security prompt fails the
  search instead of returning 0 rows; Body snippet for kept rows without a preview; `hasAttachments` flag in search rows;
  report items left out (MessageClass); failed sender lookups not cached; sort fallback tested; the smoke check times each mailbox first.
  [Addendum](DECISIONS.md#addendum-2026-12-10--faster-mail-search-review-follow-up-branch-t3outlook-search-fixes-independent-review)
- [ ] **Owner live check (company PC):** run `scripts\windows\outlook-smoke.ps1`; the 「All mailboxes, last 7 days,
  limit 50」 total (printed first, per mailbox) should finish well under 45 s (was about 36 s) and every row should have
  a snippet. Then in OEP ask for all mailboxes' mail of the last 7 days with limit 50, and check senders show SMTP addresses (not `/O=...`).

## 2026-12-10 · Release 1.0.58

- [x] Built from main `c441c45` (not pushed, not tagged, not published). Includes since 1.0.57 (main after `f2d17df`): Outlook mail and calendar through classic desktop Outlook (search, read, calendar, reply drafts, send when clearly asked; the three switches in 設定 → 本機工作台; the faster Table-based search with its review fixes: refused access reported, Body snippet fallback, attachment flag, report items left out), the Knowledge-Base builder stage pages (collapsible top row, source fields in stage 1, 審核/發布 as stages 4/5, 「管理領域…」 in the domain list, raw-data viewer, Markdown selection, custom Dashboard removed from stage 3) with the review fixes, the in-app 「回報問題」 to GitHub (de-identification, preview, device-flow sign-in; the GitHub OAuth Client ID in `config/issue-report.json` is still the placeholder, so sign-in shows `issue-report-not-configured`), the project panel ⋯ button in the conversation title row, and the Outlook smoke-check fixes. Release note: [1.0.58](releases/1.0.58.md).
- [x] Gates on main `c441c45`, run one after another, each with a fresh `OEP_DATA_DIR` under `%TEMP%\o58\<gate>` (created before the run) and `ELECTRON_RUN_AS_NODE` unset: lint (1207 files), typecheck, scan (0 hits in 2137 files), build, both Applications 9/9 each, desktop 73/73, `npm test` 1304/1305 (1 skipped, 0 failed), llm-gateway 84/85 (1 opt-in skip), kb-server 19/19, kb-live 17/17, compliance 4/4, e2e bi 15/15, kb-sources 6/6 (includes the stage pages), knowledge 49/49 (+ e2e knowledge 5/5), external helpers 44/44 + install/command/attachment 10/10, company workflows 8/8, project panel 6/6 (includes the button move), gateway catalog 2/2, project orchestration 2/2, delegation 4/4, agent plugins 68/68, `test:plugins` 30/30 (includes application upgrade 1.0.57 `1a5241a` → 1.0.58 and rollback), terminal copy 6/6, project orchestrator list 3/3, project attachment upload 1/1, delete session 1/1, composer splitter 1/1, contract orchestrator-continuation 8/8, contract local-path-redaction 20/20, `test:e2e:outlook` 25/25, `test:e2e:issue-report` 17/17, determinism (desktop) 1/1.
- [x] Known non-blocking failures (same as 1.0.57): prompt budget (system 3473 estimated tokens, budget 2972); `web-browser.test.ts` line 423, English "Gateway" in `#session-gateway-reason`. No flaky failures this run. Not run: `capabilities.test.ts` (not in the gate list; 2 cases also fail on main).
- [x] 2026-12-10 rerun after the owner closed OEP on this computer (no OEP or opencode process), against `dist/OEP-1.0.58-windows-x64-desktop.zip` with fresh `OEP_DATA_DIR` and `ELECTRON_RUN_AS_NODE` unset: `npm run test:install` 1/1, `npm run test:upgrade` 9/9. The item below is resolved.
- [x] ~~Not yet passed: packaged isolated install (`npm run test:install`) and packaged upgrade/rollback (`npm run test:upgrade`) against the 1.0.58 desktop ZIP.** Both runs, and a retry 10 minutes later, were refused by the maintenance guard (「偵測到正在執行的 OEP 或 OpenCode。請先停止服務。」: install 0/1, upgrade 2/4 with the two maintenance cases refused). Cause: the owner's normally installed OEP 1.0.56 was running on this computer (OEP.exe and its `opencode.exe`); the processes were not stopped. Rerun with OEP closed: `OEP_TEST_RELEASE=dist/OEP-1.0.58-windows-x64-desktop.zip`, fresh `OEP_DATA_DIR`, `ELECTRON_RUN_AS_NODE` unset, `npm run test:install` and `npm run test:upgrade`.
- [x] Artifacts in `dist/` (1.0.57 files kept; `SHA256SUMS` appended for the public setup and the ZIP):
  - `OEP-1.0.58-windows-x64-desktop-setup.exe` — 473,007,447 bytes, SHA-256 `ab8a5a206adbaf1a9f2ecc5fb6893d76e1f0a7b849b2a9d8cc15d00cf06a5fdf`, unsigned;
  - `OEP-1.0.58-windows-x64-desktop-company-setup.exe` — 473,007,650 bytes, SHA-256 `ec215223831c10307f8b3e5afcd7b25a1454b69e995fef14fef452c01109c1e4` (internal distribution only; built with `--company-config` and the company gateway file outside the repository, as for 1.0.57; "company config: present/valid");
  - `OEP-1.0.58-windows-x64-desktop.zip` — 915,855,003 bytes, SHA-256 `85ef8f4efbe1ef4ef2d1dac8fe1bda6ed7c4aebc3fa3b5b92420e51c1b9f9f5e`; `OEP-1.0.58-windows-x64-desktop.build.json` (8158 installed files); 128 binaries, all allowlisted;
  - `plugins/Knowledge-Base.oepapp` (1.1.1, unchanged: no change under `plugins/` since 1.0.57; same bytes) — 106,448 bytes, SHA-256 `0754a39cf0cef7500a5de2d92a21e131e982c136eb57712bc565d4c1e097de32`;
  - `plugins/BI-Knowledge.oepapp` (1.8.0, unchanged, same bytes) — 105,276 bytes, SHA-256 `825535c8d97293c16be584ae8e1bac11b267bce6438f7a3543c10596e538652c`.
- [ ] Owner: publish the public setup, `Knowledge-Base.oepapp` and `BI-Knowledge.oepapp` with `SHA256SUMS` to the share, archive 1.0.57, and keep the company setup with the internal company material (not done in this run; after the packaged tests above pass).
- [ ] Owner live checks on the company test PC after installing 1.0.58 (classic Outlook open):
  - Outlook in chat: 「昨天誰寄信給我」 lists yesterday's senders with SMTP addresses; 「明天有什麼會議」 lists tomorrow's meetings; 「整理一下今天的信」 sends nothing; save one reply draft and find it in Drafts; send a test mail to your own address only after the assistant asks and you confirm;
  - smoke script: close OEP, run `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts\windows\outlook-smoke.ps1`; note the 「All mailboxes, last 7 days, limit 50」 time per mailbox and the total (should be well under 45 s; was about 36 s) and that every row has a snippet;
  - project panel: the ⋯ button sits in the conversation title row just left of the folder button; the panel opens under it and stays inside the window;
  - Knowledge-Base stage pages: collapse/expand the top row, source fields in stage 1, 檢視原始資料, Markdown selection in stage 2, 審核/發布 as stages 4/5, 「管理領域…」 at the end of the domain list (no Application reinstall needed);
  - 「回報問題」 opens and shows sign-in as not configured until the OAuth Client ID is set.
## 2026-12-10 · Outside-project path consent for Gateway assistants (branch `t3/outside-path-consent-card`)

- [x] `oep_file_read`/`oep_file_write` ask with a per-path, per-access card instead of refusing; conversation-wide
  grants; 409 on a second answer; exclusions (data, install, secret names, device forms, 機密專案); schedule and
  delegation refuse. [Decision](DECISIONS.md#2026-12-10--consent-card-for-outside-project-paths-in-gateway-conversations-owner-request-branch-t3outside-path-consent-card)
- [x] Desktop card + attention entry; Telegram inline Allow/Deny buttons; help page `projects` (en, zh-TW).
- [x] Helper path card Allow text fixed (`t()` instead of `message()`).
- [ ] Owner confirms: Telegram buttons, write scope (create/replace ≤64 KiB), no re-ask after Deny, folder grants cover
  children, UNC network paths allowed with consent, no card for `oep_terminal`.
- [ ] Open: Codex and Cursor outside-path behaviour; an end-to-end delegation refusal test (now pure-function only).

### Review follow-up (branch `t3/outside-path-fixes`)

- [x] Refuse NTFS streams, UNC paths to this PC, admin shares on any host, 8.3 short names and trailing dot/space parts
  before any card (shared with the external helper's card).
- [x] At use: re-check the resolved path against OEP's folders and bound projects (as given and resolved); pin folder
  grants to their real location; narrow the write window (exclusive create, same-file check, no hard links).
- [x] Case-insensitive Deny check; 409 for a second queued answer; Telegram stale button after a provider change; the
  desktop card follows a live language switch.
- [ ] Owner confirms: `\localhost\c$\...` and other admin-share paths are now refused (use the drive path instead).
- [ ] Remaining (documented): a parent-folder junction swap in the instant before the write's open; no end-to-end test
  of the Telegram stale-button case (the code path is a one-line error mapping).

### Second review follow-up (branch `t3/outside-path-fixes-2`, Gemini re-check)

- [x] Reads refuse hard-linked files and use one opened handle for every check and the read; the last resolve before a
  read or write fails closed.
- [x] UNC hosts: this PC's own adapter addresses (IPv4 and IPv6) are refused; share names `.`, `..`, trailing dot or
  space, and `c$.`/`c$ ` admin spellings are refused.
- [x] Checks before a card run in an order that reveals no project or 機密專案 (`outsidePathGate`; mapping in DECISIONS);
  another assistant's 機密專案 is refused at use as `outside-path-refused`.
- [x] Answers carry `pathAccess` and `pathRunId`; the pin waits for a matching card.
- [x] Gateway route: pre-consent 8.3 rule narrowed to valid short-name spellings; the real-location check at use is
  shown to refuse real short names. The helper card keeps the strict rule.
- [ ] Owner decides: release valid 8.3 spellings such as `report~1.doc` on the Gateway route too (safe at use, but a card
  could show a short spelling of an excluded folder), or keep refusing them before consent (current).
- [ ] Gemini worktree runs: 7 `isolation-unavailable` failures not reproduced in a Claude worktree; cause not confirmed
  (see the final report of this branch; not `.phase0` junctions, not the worktree path, not a missing `OEP_PYTHON`).
  - 2026-12-10 Gemini final re-check (independent, all six second-review findings CLOSED, no new bypass): the AppContainer
    is created and Python starts, but inside it `_ctypes` / `_ssl` fail DLL initialisation (`libffi-8.dll` /
    `libcrypto-3.dll` from the staged `DLLs`), so `bootstrap.py` never reports ready. Gemini's shell runs at Medium
    integrity with BFE/MpsSvc running, and its `%TEMP%` carries an extra sandbox-group ACL; the staged copy under that
    `%TEMP%` is the likely difference. Environment-specific; decide later whether the stage should live outside `%TEMP%`.
- [ ] Optional: a confidential-project or schedule/delegation turn writing inside its OWN project gets
  `project-write-unavailable` instead of the uniform gate code (no cross-project leak; Gemini informational note).

## 2026-12-10 · Main's full terminal, Telegram terminal and the Outlook PowerShell fallback (branch `t3/main-telegram-owner-terminal`)

Owner decisions and choices in [DECISIONS](DECISIONS.md) 「Main's full terminal, Telegram terminal and the Outlook
PowerShell fallback」 (supersedes "Main = sandbox only" and "no terminal on Telegram").

- [x] Main without a project: `oep_terminal` `cwd: "folder"` as the owner in `sessions\<id>\terminal`, made on first use,
  removed on delete and again at startup; existing refusals and limits unchanged.
- [x] Owner's Telegram turns of Main and project assistants get the terminal (folder mode only; sandbox answers with a hint).
- [x] Schedules, agent tasks, delegation children and sub-agents unchanged (contract tests).
- [x] No-send helper `scripts/windows/oep-outlook-draft.ps1`, copied into Main's work folder; tested on a synthetic
  object model (`tests/contract/outlook-draft-helper.test.ts`).
- [x] `oep-office-automation` Skill: terminal fallback section (refresh marker for untouched copies); failed Outlook tools
  point at it (`fallback` field) when the turn holds the terminal.
- [x] Help topic 「讓助理在本機執行指令」 (`agent-commands`), Outlook topic pointer, zh-TW unavailable-command text.
- [x] End-to-end: `tests/e2e/main-terminal.test.ts` (desktop Main, Telegram Main, refusals, delete and restart cleanup),
  added to `test:e2e:builder`.
- [x] Gates (`ELECTRON_RUN_AS_NODE` unset, fresh `OEP_DATA_DIR` under `%TEMP%`): typecheck, lint (1216 files), scan (0 hits
  in 2156 files); `npm test` 1318/1321 with 1 skipped and 2 failures, both explained: the flaky "folder terminal releases
  the writer only after its detached child is gone" (passes alone) and the origin test that encoded "terminal on desktop
  only" (changed on purpose, commit `a7e24bd`). `test:e2e:builder` 16/16, `test:e2e:outlook` 25/25, `test:e2e:help`
  1/1, `test:e2e:project-orchestration` 2/2, `test:e2e:agent-plugins` 68/68, `agent-terminal-browser` 1/1.
  Prompt budget still fails on `system` 3460 > 2972 as on main; tools 2087 (2070 before: +17 for the work-folder clause).
- [x] Review fixes (branch `t3/main-telegram-owner-terminal-fixes`, DECISIONS addendum 2026-12-11): the work-folder
  helper and cleanup never follow a hard link, symbolic link or junction (`tests/contract/terminal-work-folder.test.ts`,
  junction case in `tests/e2e/main-terminal.test.ts`); Skill says fallback scripts save drafts only; terminal permission
  rule groups web and channel before the sub-agent check.
- [ ] Owner: on a PC with classic Outlook, ask Main in desktop chat "find the threads about <keyword> and attach each
  thread's last mail to a new draft to <address>" after an Outlook tool fails, and check the draft in Drafts. Nothing
  is sent. Not done here: this PC's Outlook was not used (real mail must not be touched).
- [ ] Owner decides: wire the Outlook driver into the Telegram service (the Outlook tools are not offered on Telegram
  today, see DECISIONS "Open"); give project assistants a copy of the helper (today Main only).
## 2026-12-10 · Outlook mail threads and new drafts (company field report, branch `t3/outlook-thread-drafts`)

- [x] Dialog probe: only the Object Model Guard prompt (English or Chinese wording, or its Allow/Deny layout) is
  `outlook-security-prompt`; Reminders, Send/Receive progress and other dialogs are `outlook-timeout`. Tests with
  synthetic window texts. [Decision](DECISIONS.md#2026-12-10--outlook-mail-threads-new-drafts-and-resumable-keyword-search-company-field-report-branch-t3outlook-thread-drafts)
- [x] Keyword search through the content index (`ci_startswith`) or a store-side `LIKE`, Body scan only when the store
  refuses both; keyword also matches sender address and To/Cc names; searches stop within a 30 s slice or at the
  300-body cap and return rows with a one-time `continuation`; a search killed by the technical timeout returns its
  progress.
- [x] `oep_outlook_threads` (grouped by conversation id or normalised subject, latest message id per thread) and
  `oep_outlook_draft` (new draft, recipients the owner wrote, messages attached as .msg or embedded, never sent);
  `oep_outlook_send` with `draft` sends a saved draft only on the owner's request. Routing for 信件串/附到草稿/草稿/mail
  thread. Tests: synthetic Siguard mailbox (17 hits → 6 threads → 1 draft with 6 attachments, never sent) at contract
  and adapter e2e level, resumable scan (3 calls of at most 300 bodies), dialog classification, routing.
- [ ] **Owner live check on the company test PC (classic Outlook open, build with this branch):** in desktop chat repeat
  「幫我在outlook找有關於Siguard的mail thread，並且把各mail thread 的最後一封信件attached到草稿，並且填好收件人 <name> <address>」
  and compare with the other agent's result: 17 messages, 6 threads, one draft in Drafts with To filled in and 6
  attachments (open each .msg), nothing sent. Note the time of the thread search, whether a `continuation` was needed,
  and whether any thread count differs (OEP groups by Outlook's conversation id first; the other agent grouped by
  subject only). Also: with a Reminders window open, a slow search must report `outlook-timeout` or partial rows, never
  `outlook-security-prompt`; then ask 「把剛剛的草稿寄出去」 only if you want the test draft sent.
- [ ] Follow-ups: local file attachments for `oep_outlook_draft` (needs a binary read through the outside-path card);
  the Office Skill's Outlook section could mention threads and drafts (bundled refresh marker).
- [x] Review fixes (2026-12-11, branch `t3/outlook-thread-drafts-fixes`): sending a draft refuses empty, non-SMTP or
  unreadable recipients and re-checks the SMTP addresses after `ResolveAll()` in the script; continuations and saved
  drafts are scoped to conversation, origin and assistant; a new draft remembers only the owner's addresses and warns
  when Outlook changed one; negated send verbs (don't send, 不要寄, 先不寄 …) never send; display names lose `;` and `\`;
  dialog-probe Chinese patterns cross line breaks; localized Drafts folders use the last change time; the per-mailbox row
  limit survives continuations; the Outlook settings browser test waits for the loaded marker. Each with a regression
  test. [Decision](DECISIONS.md#2026-12-10--outlook-threads-and-drafts-review-fixes-added-2026-12-11-branch-t3outlook-thread-drafts-fixes)
- [x] Re-check fixes (2026-12-11, branch `t3/outlook-thread-drafts-fixes2`): a resumed search whose first row is
  filtered out no longer fails; drafts and search lists are scoped by origin too, and a turn without a conversation or
  assistant shares nothing; a clause-level rule blocks any negated send verb (「先別急著寄出」, "send this draft later?
  no") while reply content after 說/saying still sends; the fake driver trims addresses. Each with a regression test.
  [Decision](DECISIONS.md#2026-12-10--outlook-threads-and-drafts-review-fixes-added-2026-12-11-branch-t3outlook-thread-drafts-fixes)
- [x] Third fix round (2026-12-11, branch `t3/outlook-thread-drafts-fixes3`): the send-intent rule became message-level
  — an explicit send verb outside quotes and reply content, and no negation, deferral or cancellation word (不要, 晚點,
  取消, not yet, nah, cancel …) anywhere; refusals ask for a clear 「寄出」. Table test "round 3" covers every proved
  bypass, the positives and the accepted over-blocks.
  [Decision](DECISIONS.md#2026-12-10--outlook-threads-and-drafts-review-fixes-added-2026-12-11-branch-t3outlook-thread-drafts-fixes)
- [x] Outlook tools in the owner's Telegram chats (owner decision 2026-12-11, branch `t3/telegram-outlook`): the Telegram
  chat service never received the Outlook driver, so Telegram turns had no `oep_outlook_*` tools. main.ts now shares
  the one `OutlookMail` with it. `tests/e2e/outlook-telegram.test.ts` (failed before the fix) covers search with a
  continuation → threads → draft → explicit send over a synthetic bot, the negation rule, a desktop draft refused from
  Telegram, Outlook closed, non-owner/group/bot updates, the three switches and a second Gateway assistant.
  [Decision](DECISIONS.md#2026-12-11--outlook-tools-in-the-owners-telegram-chats-owner-decision-branch-t3telegram-outlook)
- [ ] Owner live check (classic Outlook open, build with this branch): in your private Telegram chat with the bot ask
  「昨天誰寄信給我」, then the Siguard thread/draft request; check the draft in Outlook Drafts and that nothing was sent.

## 2026-12-11 · Computer name on each project card (owner request, branch `t3/show-project-computer-names`)

- [x] Web migration 050 `assistant_project_computers`: recorded on bind and handover, deleted with the binding, existing
  bindings seeded with this computer's name; reconciliation checks the seed; upgrade, idempotence, rollback and a
  tampered-seed refusal are tested in `tests/contract/upgrade-allowlist.test.ts`.
  [Decision](DECISIONS.md#2026-12-11--computer-name-on-each-project-card-owner-request-branch-t3show-project-computer-names)
- [x] `GET /api/agents` returns `projectFolder.computerName` and `hostAvailable`; `/project-host` returns the recorded
  name (`tests/contract/project-panel.test.ts`).
- [x] Project cards (active and archived) show the computer line with icon, ellipsis and tooltip, plus the existing
  unavailable text; help page `projects` (en, zh-TW). Browser test `tests/e2e/project-computer-browser.test.ts`
  (zh-TW/en, 1440/960/390 px, light/dark); screenshots in `docs/validation/project-computer`.
- [ ] Owner check: after upgrading, the cards on each of the owner's PCs show that PC's name.

## 2026-12-11 · Microsoft Teams read-only tools (owner decision, branch `t3/teams-readonly-tools`)

Design and choices in [DECISIONS](DECISIONS.md) 「Microsoft Teams on the web, read-only」.

- [x] Dedicated Teams Edge profile (`teams-edge\profile`) on the existing `WebEdge`; WebEdge options `handoffDoneProbe`,
  `byteLimit`, `workers`; maintenance script covers the new profile.
- [x] Page module `teams-page.ts` (all selectors, self-check, `teams-layout-unrecognized`), driver `teams-edge.ts`,
  service `teams-web.ts` with masking, scoped chat ids, untrusted-data notice and zh-TW/en errors.
- [x] Tools `oep_teams_chats`, `oep_teams_read`, `oep_teams_search`, `oep_teams_meetings`; permissions, broker,
  sub-agent exclusion and `executionScope` mirror Outlook read; Telegram owner chat wired (`useTeams`).
- [x] Settings 「讀取 Teams」 switch (default on) and "Sign in to Teams" button, `/api/settings/teams`, i18n en/zh-TW.
- [x] Routing group `teams`; prompt budget: plain turn unchanged, Teams turn +547 tool tokens (+620 total).
- [x] Help topic `docs/help/usage/teams.md`.
- [x] Tests on a synthetic fake Teams page (`tests/fixtures/teams/`): `tests/contract/teams-web.test.ts`,
  `tests/e2e/teams-edge.test.ts`, `tests/e2e/teams-chat.test.ts`, `tests/e2e/teams-settings-browser.test.ts`
  (`npm run test:e2e:teams`).
- [x] Gates (2026-12-11, `ELECTRON_RUN_AS_NODE` unset, fresh `OEP_DATA_DIR` under `%TEMP%`): typecheck, lint, scan (0 hits in
  2170 files); `test:e2e:teams` 11/11, `test:e2e:outlook` 44/44, `test:e2e:web-edge` 12/12, `test:e2e:help` 1/1;
  `npm test` 1346/1354 with 2 skipped and 6 failures, all in `external-antigravity` and `helper-model-picker` (known
  sign-in-console timing flake: 17/17 when the two files run alone, on this branch and on the base commit). Prompt budget
  fails on `system` 3459 > 2972 exactly as on the base commit `2bc9a9d` (plain turns carry no Teams text).
- [ ] **Owner live check on the company test PC (build with this branch, nothing is sent):** 1) Settings → 本機工作台 → Microsoft
  Teams（唯讀）→ 「登入 Teams」, sign in with the work account in the Edge window, wait until it closes by itself;
  2) in desktop chat ask 「我最近的 Teams 聊天有哪些」, then 「<同事> 昨天在 Teams 跟我說了什麼」 and 「找 Teams 上有關
  <關鍵字> 的討論」, and 「我今天有哪些 Teams 會議」; 3) in your private Telegram chat with the bot ask one of the same
  questions. Check that answers match Teams, addresses appear as in the Outlook tools (not masked), nothing was sent. If any answer is
  `teams-layout-unrecognized`, `teams-web-blocked` or `teams-slow`, report it with 「回報問題」 (selectors live only in
  `apps/adapter/src/runs/teams-page.ts`).
- [x] ~~Owner decides: full sender addresses in Teams results (today all masked); a Teams calendar-page source for
  meetings instead of the Outlook calendar.~~ Addresses decided 2026-12-11 (DECISIONS 「Teams addresses like Outlook」):
  shown as the Outlook read tools show them (no masking). Meeting times confirmed by the owner 2026-12-11: they stay on the Outlook
  calendar, no Teams calendar-page source.
- [x] Review fixes (branch `t3/teams-readonly-tools-fixes`, DECISIONS 「Teams read-only tools: review fixes」): `public`
  network policy with a loopback test origin only, masking before cuts, fresh search results, layout self-checks
  (unknown rows, tree headers, exact titles, Teams host, scoped "no results", focused search box, scoped Chat button and
  row clicks), 63 s operation deadline with partial reads, parallel meetings budget, dead kept tab replaced, owner-turn
  check in `TeamsWeb.invoke()`. Regression tests in `tests/e2e/teams-edge.test.ts` and `tests/contract/teams-web.test.ts`.
- [x] Second review round (branch `t3/teams-readonly-tools-fixes2`, DECISIONS 「Teams read-only tools: review fixes」 →
  "Second review round"): one deadline per tool call (read by name, person search), search freshness by a change counter
  and answer fingerprint instead of DOM marks (node reuse, re-render while pending, "no results" twice), header rule for
  small chat lists, `EdgeTab.send` abort signal for every Teams command, empty new chat placeholder, lowercased probe
  hosts. Regression tests in `tests/e2e/teams-edge.test.ts` (cold read, round 2, re-render, frozen page) and
  `tests/contract/teams-web.test.ts` (shared deadline).
- [x] Third review round (branch `t3/teams-readonly-tools-fixes3`, DECISIONS 「Teams read-only tools: third review round」):
  no answer while the search is busy (slow search with the earlier rows kept), search record and observer removed after
  every search (`disarm`), results settle across batches, a read cut at the deadline is `partial`. Regression tests in
  `tests/e2e/teams-edge.test.ts` (round 3) and `tests/contract/teams-web.test.ts` (two batches, partial read).

## 2026-12-10 · Long conversations lose the latest discussion (branch `t3/turn-context-manifest`)

Investigation and decisions: DECISIONS 2026-12-10 "Agents lose the latest discussion in long conversations".

- [x] A. Per-turn context manifest on the run record; 「進階」 summary and 「複製診斷資訊」 (zh-TW, en); no content (tests).
- [x] D. Continuation text asks the orchestrator to re-read the owner's latest messages first; later turns list earlier
  delegations without summaries (`oep_delegation_result` reads one).
- [x] E. Telegram turns use the desktop 「最近訊息則數」 and history size.
- [ ] B. Keep messages merged mid-run in later turns (today they exist only in the run they were merged into). Decide
  after manifests from a real case.
- [ ] C. A turn-based history window (for example owner turns, or a tool call and its result counted as one) instead of
  counting every message. Decide after manifests from a real case.
- [ ] Owner: collect 「複製診斷資訊」 from the colleague's long conversation once this ships, to choose between B and C.
- [ ] Optional: add the latest manifests to the Doctor / 「回報問題」 summary (needs a new allow-listed area).

## 2026-12-11 · Release 1.0.59

- [x] Built from main `aa80e76` (not pushed, not tagged, not published). Includes since 1.0.58 (`c441c45`): read-only
  Microsoft Teams tools; Outlook mail threads, new drafts and faster resumable keyword search with their review fixes;
  Outlook in the owner's Telegram DMs; Main's and the owner's Telegram local terminal with the no-send Outlook
  PowerShell fallback; the outside-path consent card for Gateway assistants with two review rounds; the computer name on
  each project card; the turn context manifest (context line in 進階), the project orchestrator following the latest
  instructions and the desktop history limits on Telegram turns; the KB stage-pages test race fix. Release note:
  [1.0.59](releases/1.0.59.md).
- [x] Gates on main `aa80e76`, run one after another, each with a fresh `OEP_DATA_DIR` under `%TEMP%\o59\<gate>`
  (created before the run) and `ELECTRON_RUN_AS_NODE` unset: lint (1237 files), typecheck, scan (0 hits in 2185 files),
  build, both Applications 9/9 each, desktop 73/73, `npm test` 1369/1372 (2 skipped, 1 failed: see below), llm-gateway
  84/85 (1 opt-in skip), kb-server 19/19, kb-live 17/17, compliance 4/4, e2e bi 15/15, kb-sources 6/6 (includes the stage
  pages), knowledge 49/49, e2e knowledge 4/5 in the run (see below), external helpers 44/44 + install/command/attachment
  10/10, company workflows 8/8, project panel 6/6, gateway catalog 2/2, project orchestration 2/2, delegation 4/4, agent
  plugins 68/68, `test:plugins` 30/30 (includes application upgrade 1.0.58 `c441c45` → 1.0.59 and rollback, with
  `OEP_PREVIOUS_REF=c441c45`), terminal copy 6/6, project orchestrator list 3/3, project attachment upload 1/1, delete
  session 1/1, composer splitter 1/1, contract orchestrator-continuation 10/10, contract local-path-redaction 20/20,
  `test:e2e:outlook` 44/44, `test:e2e:issue-report` 17/17, `test:e2e:teams` 27/27, context manifest (contract +
  `context-manifest-browser`) 5/5, project computer name (`project-computer-browser`) 6/6, outside-path card
  (`gateway-outside-paths` contract + `agent-path-card-browser`) 12/12, determinism (desktop, version 1.0.59) 1/1.
- [x] Two failures in the sequential run, both passing when rerun alone right after with a fresh `OEP_DATA_DIR`
  (timeouts while other agents' test runs and several hung test processes from 12/08–12/11 shared this computer; those
  processes were not touched): `tests/contract/chat-workflow-preview.test.ts` "Probe deadline expired" after 67 s (rerun
  1/1); `tests/e2e/knowledge.test.ts:1028` "uses the same validated knowledge service from Chromium and OpenCode chat
  MCP", session state without messages (the OpenCode message list call failed) (rerun `test:e2e:knowledge` 5/5).
- [x] Known non-blocking failures (same as 1.0.58): prompt budget (system 3468 estimated tokens, budget 2972);
  `web-browser.test.ts` line 423, English "Gateway" in `#session-gateway-reason`. Not run: `capabilities.test.ts` (not in
  the gate list; 2 known cases fail on main: SOP read 422 and a fetch timeout).
- [x] ~~Not yet passed: packaged isolated install (`npm run test:install`) and packaged upgrade/rollback
  (`npm run test:upgrade`) against `dist/OEP-1.0.59-windows-x64-desktop.zip`: waiting for the owner to close OEP.~~
  Passed on the rebuild from `0c94e6d` (see "Rebuild from main `0c94e6d`" below: install 1/1, upgrade 9/9). Both
  were refused by the maintenance guard (「偵測到正在執行的 OEP 或 OpenCode。請先停止服務。」: install 0/1, upgrade 2/4 with
  the two maintenance cases refused); an `opencode` process was running on this computer and was not stopped. Rerun with
  no OEP or opencode process: `OEP_TEST_RELEASE=dist/OEP-1.0.59-windows-x64-desktop.zip`, fresh `OEP_DATA_DIR`,
  `ELECTRON_RUN_AS_NODE` unset, `npm run test:install` and `npm run test:upgrade`.
- [x] Artifacts in `dist/` from `aa80e76` (superseded and overwritten by the rebuild from `0c94e6d` below; 1.0.58 files kept; the build appended the public setup and the ZIP to `SHA256SUMS`):
  - `OEP-1.0.59-windows-x64-desktop-setup.exe` — 473,088,304 bytes, SHA-256 `6748064a4db8750a3cfd419146994c810fbcba7e23a279be378ce4ce3afad935`, unsigned;
  - `OEP-1.0.59-windows-x64-desktop-company-setup.exe` — 473,088,506 bytes, SHA-256 `95b503cfe781bf28720f4384b41cf1b2bf83bfe4b02905e1cf839fe458eee65a` (internal distribution only; built with `--company-config` and the company gateway file outside the repository, as for 1.0.58; "company config: present/valid");
  - `OEP-1.0.59-windows-x64-desktop.zip` — 916,170,388 bytes, SHA-256 `1ddfbdfdaf3bd22f6346cb7773059cb00d5cbc472acf33892294e1de13cca14b`; `OEP-1.0.59-windows-x64-desktop.build.json` (8169 installed files); 128 binaries, all allowlisted;
  - `plugins/Knowledge-Base.oepapp` (1.1.1, unchanged, same bytes) — 106,448 bytes, SHA-256 `0754a39cf0cef7500a5de2d92a21e131e982c136eb57712bc565d4c1e097de32`;
  - `plugins/BI-Knowledge.oepapp` (1.8.0, unchanged, same bytes) — 105,276 bytes, SHA-256 `825535c8d97293c16be584ae8e1bac11b267bce6438f7a3543c10596e538652c`.
- [ ] Owner: publish the public setup, `Knowledge-Base.oepapp` and `BI-Knowledge.oepapp` with `SHA256SUMS` to the share,
  archive 1.0.58, and keep the company setup with the internal company material (after the packaged tests above pass).
- [ ] Owner live checks on the company test PC after installing 1.0.59 (classic Outlook open, real mail untouched except your own
  test draft):
  - Outlook threads and drafts: 「幫我在outlook找有關於<keyword>的mail thread，並且把各mail thread 的最後一封信件attached到草稿，並且填好收件人 <your own address>」;
    the threads are listed, one draft appears in Drafts with To filled in and one .msg per thread (open each), nothing is
    sent; note the search time and whether a continuation was needed;
  - Teams: turn on Teams in 設定, sign in in the Edge window OEP opens, then ask 「Teams 最近有誰找我」 and 「明天 Teams 有什麼會議」;
    answers list real chats and meetings and nothing is posted or changed in Teams;
  - Teams queries work while the Teams desktop app is open (owner requirement 2026-12-11): keep the Teams desktop app
    running, then ask the Teams questions above; the answers match and the desktop app keeps working;
  - Outlook in Telegram: in your own Telegram DM with the OEP bot ask 「昨天誰寄信給我」; the answer lists senders; a request
    to send asks first;
  - project computer name: every project card (including archived ones) shows this computer's name; hover shows the
    full name;
  - Knowledge-Base stage pages: collapse/expand the top row, source fields in stage 1, 檢視原始資料, Markdown selection in
    stage 2, 審核/發布 as stages 4/5, 「管理領域…」 at the end of the domain list;
  - context line in 進階: in a long conversation open 進階 on the latest turn; it shows how many history messages were
    sent (turn range), how many were dropped by the limit, tool messages and the standing-context size, and
    「複製診斷資訊」 copies these numbers without message text.

### Rebuild from main `0c94e6d` (adds the Teams real-page fixes merged in `dbab39f` and a docs wording commit)

- [x] Gates on main `0c94e6d` (not pushed), the Windows CI list run one after another, each with a fresh `OEP_DATA_DIR`
  under `%TEMP%` and `ELECTRON_RUN_AS_NODE` unset; `.phase0\assets` and `.phase0\source` real files: lint (1238
  files), typecheck, `npm test` 1372/1374 (2 skipped, 0 failed), `test:ingest` 16/16, `test:knowledge` 49/49,
  `test:telegram` 8/9 (see below), `test:compliance` 4/4, `test:release:determinism` 1/1, scan (0 hits in 2186 files),
  `build:release -- 0.0.0 <temporary folder>` (standard ZIP built and scanned, 2 binaries allowlisted).
- [x] Packaged tests against the rebuilt `dist/OEP-1.0.59-windows-x64-desktop.zip` (`OEP_TEST_RELEASE`), with no OEP
  launcher, runtime worker or OpenCode process running: `test:install` 1/1, `test:backup` 1/1, `test:upgrade` 9/9.
- [x] `test:e2e:browser`, each of its 27 test files run alone: 23 files pass (acceptance-friction 3/3, composer-image-turn
  1/1, transcript-navigation 1/1, assistant-project-browser (script, passed), office-preview 1/1, web-tools 16/16, attention 1/1,
  project-terminal 5/5, terminal-copy 1/1, composer-splitter 1/1, project-archive 6/6, project-computer 6/6,
  secret-entry 1/1, agent-terminal 1/1, long-conversation 2/2, llm-gateway 7/7, helper-install 2/2, build-plan 1/1,
  turn-routing 1/1, delete-session 1/1, issue-report 1/1, agent-path-card 1/1, context-manifest 1/1).
  `test:e2e:teams` 32/32.
- [ ] Failures, all also on `aa80e76` or already known (not caused by the commits since the first 1.0.59 build, which
  touch only Teams/Outlook files):
  - known: `composer-assistant-settings` 0/2 ("The gear is disabled without a session"); `web-browser.test.ts` line 423
    (English "Gateway" in `#session-gateway-reason`); `doctor-self-service` 0/1 (`application` vs `plugin` kind);
    `test:e2e:prompt-budget` 0/1 (system 3468 estimated tokens, budget 2972; not in the gate list, run separately);
  - `test:telegram` "paired channel settings verify a third bot, route specialist sessions and drain before rebinding"
    fails every run (2 of 2 here, and on `aa80e76`): the helper receives the `[OEP conversation handoff]` wrapper where
    the test expects the plain message `Synthetic input 73 event 5` (`tests/integration/telegram.test.ts:341`). Needs a
    fix (test or handoff behaviour); not in the first 1.0.59 run's list;
  - `opencode-recovery-browser` "the OpenCode busy notice uses the warning style" is intermittent: 1/2 in the gate run,
    reruns 1 pass and 2 fail; on `aa80e76` 2 pass and 1 fail. "Browser evaluation failed" at line 117, clicking the
    conversation right after the reload (likely a test race).
- [x] Artifacts in `dist/` (replace the first 1.0.59 build; `SHA256SUMS` updated for the public setup and the ZIP):
  - `OEP-1.0.59-windows-x64-desktop-setup.exe` — 473,091,308 bytes, SHA-256 `da9377670e50417523bc823ecfcf7e73c90c3b2e9524de80976583a310e14902`, unsigned;
  - `OEP-1.0.59-windows-x64-desktop-company-setup.exe` — 473,091,509 bytes, SHA-256 `cb9b3f6d36057e522fc494ba04afe1a1ec241a9f61cf8ad36d092801231fa202` (internal distribution only; `--company-config` with the company gateway file outside the repository; "company config: present/valid");
  - `OEP-1.0.59-windows-x64-desktop.zip` — 916,194,265 bytes, SHA-256 `615688c00d525ac6b54146d5b459f48e6d988ec1709517fa34ad1bd4a5577bb0`; `OEP-1.0.59-windows-x64-desktop.build.json` (8170 installed files); 128 binaries, all allowlisted;
  - `plugins/Knowledge-Base.oepapp` and `plugins/BI-Knowledge.oepapp` unchanged (same SHA-256 as above).

## 2026-12-11 · Teams selectors for the real page (company field report, branch `t3/teams-real-layout`)

Design and choices in [DECISIONS](DECISIONS.md) 「Teams selectors for the real page」. Blocks release 1.0.59.

- [x] `teams-page.ts` follows the structure-only probe of the live page: chat tree `simple-collab-dnd-rail`, only
  `data-item-type="chat"` rows, one row per conversation, meeting chats by key, text-only list times, Chat button by
  label (en/zh-TW) inside the app shell, main area `app-layout-area--main`, header `h2[data-tid=chat-title]`, message
  author/time/body also from the message's own row, divider rows ignored. Older candidates kept as fallbacks.
- [x] `teams-time.ts`: list times from their shown text in en and zh-TW (time, Yesterday/昨天, weekday, dates).
- [x] `teams-layout-unrecognized` names the exact missing part in `detail.missing` and in the owner-facing text;
  collapsed folders → `chat-folders-collapsed`.
- [x] Fake page defaults to a synthetic copy of the probed structure (en and zh-TW; `structure: 'legacy'` keeps the old
  one); new e2e test for both languages, legacy, collapsed folders and authors beside the message; contract tests for
  shown-time parsing and the live tree program.
- [x] Help `teams` (en, zh-TW): the Teams desktop app may stay open. A company test PC live check added under 1.0.59.
- [x] Verified: typecheck, lint, scan, Teams contract 17/17, `test:e2e:teams` 30/30 (first runs found a fixture
  form-submit bug and an empty-chat divider bug, both fixed before the final run).
- [ ] Owner live test on the company test PC (structure details still unverified, see DECISIONS): `oep_teams_chats`, a read of a
  1:1, a group and a meeting chat, a search, with the Teams desktop app open; if a `teams-layout-unrecognized` names
  `message-*` or `search-*`, a second structure-only probe of the message pane and the search results page is needed.

## 2026-12-11 · Teams trigger, shown times and message rows (review of `t3/teams-real-layout`)

Design and choices in [DECISIONS](DECISIONS.md) 「Teams trigger, shown times and message rows」. Part of release 1.0.59.

- [x] Bare "teams" needs a messaging word (查/看 + teams still counts); negatives such as 「我們有三個teams」 tested.
- [x] `parseShownTime` refuses Tomorrow/明天/明日/後天/前天/民國 and re-validates a date rolled back a year (2/29).
- [x] Typed chat tree with untyped leaf rows and no chat rows → `teams-layout-unrecognized`, empty list still empty.
- [x] Message pane from the second structure probe: runway rows, parts keyed by `data-mid`, dividers skipped, unknown rows
  refused (`message-row`), attachment-only messages, no author borrowing on the live pane.
- [x] Search results from the second structure probe (all-messages treegrid rows, text-only dates); suggestion popup ignored.
- [x] Fake page mirrors the probed message pane and results page (synthetic content only).
- [ ] Owner live test on the owner's PC: read a group and a meeting chat (system rows unverified), a search with results and one
  without, in en and zh-TW, with the Teams desktop app open.

## 2026-12-11 · Teams review fixes: unknown rows in older history, search busy marks, trigger guard

- [x] Unknown message rows / ids (`message-row`, `message-id`) end the wait and refuse at once, for the asked chat's title
  only; an unknown row reached by scrolling back refuses the read instead of returning only the newer messages.
- [x] Search busy check and observer cover every main area (the results page's own `[role=main]` and the layout's
  `app-layout-area--main`), so a busy mark or change in the search header counts.
- [x] Teams trigger: bare teams + 會議 no longer fires for 會議紀錄/記錄 (meeting minutes), as in the Outlook trigger.
- [x] Verified: lint, typecheck, scan 0 hits, contract (Teams + Outlook + tool-group users) 90/90, `test:e2e:teams` 32/32;
  both new e2e tests fail without the fixes.
- [x] Second review (Gemini, ready) follow-ups fixed: a `scroll-up` that cannot find the pane refuses instead of returning
  the newer messages; the adjacent teams+會議 pattern also skips 會議紀錄/記錄 (contract 17/17, `test:e2e:teams` 32/32).
- [ ] Open LOW notes from the second review (watch in the owner's live test):
  - Two chats with the same title: if the previous one has an unknown row, opening the other may refuse at once while
    the pane is still switching (title-only pane identity). Fix idea: compare the selected chat key too.
  - An older batch that takes longer than 3 s returns the newer messages without `partial`.
  - The busy check covers all of `app-layout-area--main`; a widget there that stays busy would make search answer
    `search-results` instead of `teams-slow`. Narrow to the search header + `[role=main]` if seen live.
  - Test gaps: a delayed chat switch in the fake page; `scroll-up` returning `missing`.

## 2026-12-11 · Codex sign-in failures name `codex login` (owner report on 1.0.58, target 1.0.60, branch `t3/codex-workspace-routing`)

- [x] Root cause: a stale Codex ChatGPT sign-in; Codex 0.174 reported it as `workspace routing discovery failed` (owner
  confirmed `codex login` fixed it). OEP's helper environment and answer handling were read and need no change (DECISIONS
  「Codex sign-in failures name `codex login`」).
- [x] `external-cli-codex-sign-in`: Codex sign-in and workspace-routing failures tell the owner to run `codex login` (zh-TW
  and en, server and web catalogs, delegation event label). Tests: `tests/contract/external-failure.test.ts` (mapping of
  each message, exceptions, both catalogs) and the fake Codex case in `tests/e2e/external-helpers.test.ts` (error stream,
  exit code 1).
- [ ] Owner check on 1.0.60: if the message appears again, run `codex login` in a terminal (or sign in again under
  Settings → LLM Provider) and resend the message.

## 2026-12-11 · Knowledge Server connection behind ⚙ and clear connection errors (owner request, branch `t3/kb-server-connection-settings-2`, target 1.0.60)

DECISIONS 「Knowledge Server connection behind ⚙ and clear connection errors」. OEP core only; Knowledge-Base Application
package unchanged (1.1.1, no bump).

- [x] Adapter: `ServiceFailure` with address, port, step and the server's safe error text; codes `service-refused`,
  `service-timeout`, `service-dns`, `service-certificate`, `service-pin-changed`, `service-auth`, `service-marketplace-*`
  (with step), `service-offline`, `service-failed`. A time limit is never `operation-failed` (field case: unroutable
  address, 15 s `TimeoutError`). One adapter log line per failed source request (code, step, host:port).
  `OEP_KB_CONNECT_TIMEOUT_MS` for tests.
- [x] Page: ⚙ and the connection state (dot, 「已連線 192.0.2.10」 / 「未連線」) at the top right above the top row; the
  side panel holds address, hint, connect, trust buttons, status and identity; stage 1 keeps the repository choice and,
  while not connected, 「尚未連線知識庫伺服器 — 按右上角 ⚙ 設定」 with a button. Messages name address, port and step in
  zh-TW and en. Help `docs/help/usage/knowledge-build.md` (en and zh-TW) updated.
- [x] Tests: `tests/contract/kb-connection-errors.test.ts` (closed port, silent listener, Stop, DNS, wrong-host and changed
  certificate, Marketplace ticket, exchange refusals, `/v1/me` 401/403, unexpected error, log lines, safe text);
  `tests/e2e/kb-sources.test.ts` new Chromium test in zh-TW and en, earlier tests use ⚙.
- [x] Screenshots `docs/validation/kb-server-settings/` (before from `main`: the generic message; after: not connected,
  timeout, connected, at 1440 px zh-TW and 390 px en; synthetic addresses only).
- [x] Gates (2026-12-11, `ELECTRON_RUN_AS_NODE` unset, fresh `OEP_DATA_DIR` under `%TEMP%`): typecheck, lint (1234 files),
  scan (0 hits in 2186 files); `test:e2e:kb-sources` 7/7 (stage-pages test included), `test:e2e:knowledge` 5/5,
  `test:e2e:bi-plugin` 15/15, `test:plugins` 30/30; KB contract tests (`kb-connection-errors`, `kb-marketplace`,
  `kb-openlab-client`, `kb-sources`, `knowledge-attachments`) 42/42 three runs in a row; `oep-help` 15/15. Full `npm test`
  not run (not required for this task).
- [ ] **Owner live check (build with this branch, synthetic steps only on your own network):** 1) open 建立知識庫, check
  ⚙ and 「未連線」 or 「已連線 <address>」 at the top right; 2) press ⚙, type the Knowledge Server's install-time LAN address,
  press 「以我的市集帳號連線」; 3) if it fails, the panel now names the address, port and step; report that text (not a
  screenshot of credentials) with 「回報問題」. The adapter log has one `Knowledge source request failed: code=…` line.

## 2026-12-11 · Built-in 業務訪談 (Sales interview) assistant (branch `t3/sales-interview-bot`, target 1.0.60)

Decisions: DECISIONS 2026-12-11 「Built-in 業務訪談 (Sales interview) assistant instead of a Workflow」.

- [x] Skill `sales-interview` (zh-TW first, en), default set 7, off by default; `End customer` (終端客戶) field key.
- [x] Tool `oep_sales_interview_save`: saves to Sales 筆記 through `saveKnowledgeCard`; owner desktop and Telegram turns
  of an assistant with the Skill only.
- [x] Template: `POST /api/agents { template: 'sales-interview', locale }` and 「新增業務訪談助手」 in the new-assistant form.
- [x] Help page `docs/help/usage/sales-interview.md` (en, zh-TW); Workflow builder Skill note (refreshed on the untouched copy).
- [x] Tests: `tests/e2e/sales-interview.test.ts` in `npm run test:e2e:browser` (runs in Windows CI and the release gates) (template in zh-TW and en, one missing
  field then follow-up, 待確認, decline saves nothing, yes saves one card with the right fields next to a photo note, list
  and search, Main never gets the tool, Telegram en); `tests/contract/sales-interview.test.ts`; default-skills set 7 and
  builder refresh tests.
- [ ] **Standing live acceptance (every release, alongside the Application acceptance), including the company test PC:**
  1. In the agent list press + → 「新增業務訪談助手」; check the new assistant 「業務訪談」 runs on the LLM Gateway and has only
     the `sales-interview` Skill (its Ability tab). Switch the UI to English once and check "Add a Sales interview assistant".
  2. Desktop chat with it: paste synthetic notes missing one required field (for example no decision maker); the reply
     shows 已有／還缺 and asks only for that field. Answer 「不知道」: it becomes 待確認 and is not asked again.
  3. The full record and 「要儲存這筆訪談紀錄嗎？」 appear; answer 「先不要」: nothing new in 知識 → Sales 筆記. Edit one field,
     answer 「要」: the reply names the card title and ID; the card appears in Sales 筆記 with the same values (wording,
     currency, qualifiers unchanged; Date today when none was given) next to the photo-note cards, and search finds it.
  4. Bind a Telegram bot to the assistant (Channel tab) and repeat a short interview in English from the owner's private
     chat; the record saves with origin telegram-interview.
  5. Ask the main agent for "a Workflow that guides a salesperson through recording a customer interview": it should
     suggest the 業務訪談 assistant instead of building a Workflow.
  Record the OEP version, pass/fail per step and any error code.

## 2026-12-11 · Chat message cards (owner request, release 1.0.60, branch `t3/chat-message-cards`)

Decisions: DECISIONS 2026-12-11 "Chat message cards".

- [x] 1. Only Workflow runs and previews keep a tool card; other tool calls are one-line rows that expand on click.
- [x] 2. Terminal cards: 「執行」 runs PowerShell (and one-line cmd) through the agent terminal folder path, output and exit
  code in the card, Stop, existing refusals reported; bash blocks labelled instead; not in read-only, agent task,
  scheduled, delegated or Telegram views.
- [x] 3. Code cards for md, html, yaml, python, js, ts, json: highlight.js, line numbers, copy, download, collapse > 30 lines.
- [x] 4. Image and PDF thumbnails for attachments and helper-produced files; image dialog, PDF opens the existing preview.
- [x] 5. The owner's messages as a user card.
- [x] Tests: `tests/contract/card-commands.test.ts`; `tests/e2e/chat-cards-browser.test.ts` (zh-TW, en, 1440 and 390 px) in
  `test:e2e:browser`; screenshots in `docs/validation/chat-cards`. Help topic `chat-cards`, `agent-commands` updated.
- [ ] Owner: confirm the bash choice (note, no 「執行」) and that 「在終端機執行」 stays beside 「執行」 in project conversations.
- [ ] Field check on a real install: a project conversation's 「執行」 while an assistant turn holds the writer lock waits
  for the lock like the assistant's own commands (not covered by the e2e test, which uses Main's work folder).
- [x] Review fixes (Gemini, 2026-12-11; DECISIONS 2026-12-11 "Chat message cards: review fixes"): unattended marker for
  every agent-task and scheduled conversation (no 「執行」, route 409); external content note on runnable blocks; folder
  identity and grant re-check for project card runs; global pruning and limits; `lang:file` fences; polling error and
  missing exit code text; card runs end before the work folder is removed; object URLs revoked on eviction.
- [ ] Owner: should helper and subagent child conversations (`origin: 'delegation'`) also hide 「執行」? Not changed.


## 2026-12-11 · Marketplace uploads for agent plugins, Applications and MCP servers (owner request, design on branch `t3/marketplace-package-uploads`)

Design and contract: [MARKETPLACE_PACKAGES_DESIGN.md](design/MARKETPLACE_PACKAGES_DESIGN.md) ·
[MARKETPLACE_PACKAGES_V2_CONTRACT.md](design/MARKETPLACE_PACKAGES_V2_CONTRACT.md) ·
[Decision](DECISIONS.md#2026-12-11--marketplace-uploads-for-agent-plugins-applications-and-mcp-servers-owner-request-design-branch-t3marketplace-package-uploads)

- [x] Design, wire contract v2, five package formats shared with offline import/export, DECISIONS entry.
- [x] Owner answers to the ten questions (design note §8), all as recommended. [Decision](DECISIONS.md#2026-12-11--owner-answers-to-the-marketplace-package-questions-design-note-8)

**AEP track** (repo `agentic-ai-team-platform`, new branch from `6411d20b`; test server on 18775/18776, never 8776):
- [x] A1 Kinds (`mcp`, `agent_plugin`, `application`, `skill_package`), `marketplace/features`, `select` for the new
  kinds, sync excludes download-only kinds, config fields (code 1.0 d, test 0.5 d).
- [x] A2 MCP descriptors on `assets/submit` with `team`; inline `assets/download` (code 1.0, test 0.5). Released OEP
  works after this step.
- [x] A3 Package store, inline `submit-package` (`application`, `skill_package`), approval of exact bytes,
  administrator-only approval (code 1.5, test 1.0).
- [x] A4 Upload sessions, chunk `PUT`, sweep, quotas, verification worker, socket timeouts (code 2.0, test 1.0).
- [x] A5 Inspection report, ZIP and manifest checks, forbidden paths, secret scan, antivirus hook (code 2.0, test 1.0).
- [x] A6 Download link, `GET` with Range, admin package route, deprecated-but-selected rule, audit (code 1.0, test 0.5).
- [x] A7 Admin review UI with the inspection report (code 1.0, test 0.5).
- [x] AEP docs: `CONTRACTS.md`, `DECISIONS.md`, `docs/phases/MARKETPLACE_PACKAGES.md`, `START-HERE.md` (package store,
  disk, antivirus, backup before upgrade).

- AEP A1–A7 done 2026-12-13 on AEP branch `t3/marketplace-packages-v2` (head `8ebd4d59`, not merged or deployed): OEP
  client interop 13/13 on test ports; AEP suite 4039 passed, 0 failed; Gemini review (2 MEDIUM, 5 LOW incl. a follow-up)
  fixed and re-checked clean. Interop found three server bugs, all fixed on the AEP side (content digest order,
  Application `payload/` layout, stalled chunk answering 404 instead of `400 chunk_size`); OEP needs no change.
- [x] Live Marketplace upgraded 0.1.2 → 0.1.3 on 2026-12-13 by the owner (bundle
  `aep-shared-platform-preview-0.1.3-03a51d7a0222.zip`, SHA-256 `bf45d928ebe19287b76cb183c41631b0b722fcac233ea7b67dc599563f96045c`,
  built from AEP `03a51d7a`; interop 13/13 against the installed bundle on test ports before). Script
  `OEP-ops/update-marketplace-0.1.3.ps1`: hash and disk check, backup, install (kept `platform.json`), member and bridge
  health 200, v2 features route 401 (present, sign-in required). Backup kept next to the install folder; rollback
  steps printed by the script. Agent plugins and Applications now need a second administrator to approve.
- [ ] Check an upload from OEP 1.0.61 against the live Marketplace (no more 「市集尚未支援上傳…」) and the admin review page.
- [ ] Owner: merge AEP `t3/marketplace-packages-v2` into its main line (not done; AEP stays branch-only until approved).

**OEP track** (this repo, branch `t3/marketplace-client-v2`, 2026-12-11): [Decision](DECISIONS.md#2026-12-11--marketplace-v2-client-uploads-downloads-and-installs-of-packages-branch-t3marketplace-client-v2)
- [x] O0 Merged `t3/marketplace-package-uploads`, `t3/offline-capability-file-sharing` and
  `t3/stream-large-mcp-plugin-export` (conflicts only in DECISIONS/TASKS, both sides kept).
- [x] O1 `share-platform/package-formats.ts` shared with offline import/export; ZIPs use the plugin export writer.
- [x] O2 Features v2 parsing, streaming `PUT`/`GET` transport.
- [x] O3 Upload manager `share-platform/uploads.ts`: journal, outbox copy, chunk retries, renewal, restart resume,
  pause/resume/cancel, progress, inspection and review status.
- [x] O4 Publish: agent plugin, Application and Skill package through uploads, MCP bundle
  (`agent-plugins/mcp-bundle.ts`), declaration, deprecate.
- [x] O5 Download manager `share-platform/downloads.ts` (Range resume, digest checks), install routing, plugin consent
  dialog, receipts with content digest, plugin settings opened after install.
- [x] O6 上傳到市集 buttons on MCP, plugin, Application, Skill and Workflow cards; upload list and dialogs; zh-TW/en;
  help page `marketplace-upload` plus `marketplace-install` and `marketplace-publish` updates.
- [x] O7 Synthetic Marketplace v2 fixture, `tests/contract/share-package-transfers.test.ts` (in `npm test`),
  `tests/e2e/share-packages.test.ts` (in `test:share-platform`), Chromium test
  `tests/e2e/share-packages-browser.test.ts` (`npm run test:share-packages-browser`, zh-TW and en).
- [ ] Screenshots of the upload list and plugin consent dialog for `docs/validation/` (not taken yet).

**Joint:**
- [ ] Integration against a local test AEP on 18776 (design note §5.3), about 2 days after A4 and O3.
- [ ] Owner deploys AEP; live checklist with a test namespace.

## 2026-12-10 · Large plugins with their data, streamed install and 匯出 (owner request, branch `t3/stream-large-mcp-plugin-export`)

- [x] Plugin and ZIP limits 512 MiB (5000 files and depth unchanged); streamed upload, extraction, hashing and staged
  install with atomic rename; every ZIP safety check kept. [Decision](DECISIONS.md#2026-12-10--large-plugins-with-their-data-streamed-install-and-匯出-owner-request-branch-t3stream-large-mcp-plugin-export)
- [x] Start-up check: small files and MCP programs now, large data files in the background.
- [x] 匯出 on each plugin card: reproducible ZIP without settings; save dialog in the desktop app.
- [x] Upload progress and busy lines; a ZIP over the limit is refused with the limit named.
- [x] Tests: `tests/contract/agent-plugin-streaming.test.ts`, `tests/e2e/agent-plugin-large.test.ts`
  (`npm run test:e2e:agent-plugins-large`; screenshots with `OEP_CAPTURE_AGENT_PLUGIN_EXPORT=1` in
  `docs/validation/agent-plugin-export/`); help page `agent-plugins` (en, zh-TW).
- [ ] Owner confirms: the Claude Code helper view copies a plugin's data files into its per-turn folder (streamed, no
  memory; skipping data files there is the alternative); the new 64 MiB Markdown total; export file name
  `<name>-<version>.zip`; level-1 deflate for large files; preview staging uses disk for up to 10 minutes.
- [ ] Try the colleague's real MCP server ZIP on a PC with OEP once the branch is released.
- [x] Review fixes (branch `t3/stream-large-mcp-plugin-export-fixes`): cancelled preview removes its staging folder;
  slow ZIP uploads lift the 30 s body deadline (one-hour ceiling); a missing stored file makes 匯出 answer 409 and marks
  the plugin; 匯出 streams through a one-time download link and refreshes the card after an integrity failure; sizes
  just over the limit show 512.1 MiB; macOS (host 19) symlink entries refused. [Decision](DECISIONS.md#2026-12-11--review-fixes-for-large-plugins-and-匯出-branch-t3stream-large-mcp-plugin-export-fixes)
- [x] Re-check fixes: the body deadline is kept until the request body ends or closes (a keep-alive response that ended
  before an unread body arrived no longer clears it); unfetched one-time export links keep at most four ZIPs on disk.
- [ ] Known flake: the 130 MB install memory check in `tests/e2e/agent-plugin-large.test.ts` failed once in three runs on
  a loaded machine (`keptAfterCollection` 87 MiB vs the 32 MiB ceiling); passes when rerun. Investigate before relaxing it.
- [ ] Merge `t3/stream-large-mcp-plugin-export-fixes` into `t3/marketplace-client-v2`.


## 2026-12-11 · Self-contained Application UI (owner decision 選 A, ships in the combined 1.0.60)

Design: [APPLICATION_SELF_CONTAINED_UI](design/APPLICATION_SELF_CONTAINED_UI.md). Decision: DECISIONS 2026-12-11
「Applications truly independent of the OEP core」. Estimates are AI-agent working days (coding / testing).

- [x] Design document, DECISIONS entry and this task list (branch `t3/application-self-contained-ui-design`).
- [x] Owner: answer the six questions in §8 of the design. 2026-12-11: all six recommendations accepted, every release
  number one earlier (design §8.1; DECISIONS 2026-12-11 「Self-contained Applications: owner answers…」).
- [x] Phase 0 · Spike (1.5 / 0.5): opaque iframe in the desktop and browser workbench, asset route with the page grant
  in the path, CSP, `will-frame-navigate` lock, WebRTC measurement, pdf.js with a `blob:` worker, CDP access to the
  frame in `tests/e2e/chromium.ts`. Record results in DECISIONS.
- [x] Phase 1 · Bridge core (3 / 2): manifest `ui` entry and contract 1.3.0; UI asset route; `apps/web/src/app-frame.js`;
  `@oep/app-bridge`; forwarding to `runtime.call`; byte transfer; `viewer.*`, `session.*`, theme, locale, `nav.*`,
  `notify.*`, `secrets.status/request`; only the methods the KB page needs.
  Done 2026-12-12 (branch `t3/application-self-contained-ui`): results and choices in DECISIONS 2026-12-12
  「Self-contained Applications phases 0–1」; tests `tests/contract/app-bridge.test.ts` and
  `npm run test:e2e:application-ui` (zh-TW/en, dark, 390 px, isolation probes, import update, version mismatch).
- [x] Phase 2 · KB builder into `oep.kb-sources` 1.2.0, first value (5 / 4): `plugins/shared-ui`, strings, Git token
  through `secrets.request`, `localStorage` seeding, legacy fallback and update notice for ≤ 1.1.x, port
  `tests/e2e/kb-sources.test.ts` into the frame, import-only update test (design §4.4).
  Done 2026-12-12. The builder page is built from the workbench modules (DECISIONS 2026-12-12 「Self-contained
  Applications phases 2–5」). Frame tests are in `npm run test:e2e:application-builders`. The large suite stays on the
  test-only legacy package until 1.0.62 (`npm run build:plugin:legacy`).
- [x] Phase 3 · BI Knowledge into `oep.bi-knowledge` 1.9.0 (3 / 3): same for BI, including PDF rendering in the frame.
  Done 2026-12-12; nothing slipped. `bi-plugin` and `bi-ocr` use the legacy BI package (1.8.0) until 1.0.62.
- [x] Phase 4 · App SDK (2 / 1.5): `page-ui` template, UI asset validation, `preview` with a fake host, help topic
  `application-development`, bundled-SDK e2e. Done 2026-12-12. `oep-app build` was not added (DECISIONS). Tests:
  `tests/contract/app-sdk-page-ui.test.ts`, `npm run test:e2e:application-sdk` (template → preview → pack → install →
  run in OEP), `tests/e2e/app-sdk-bundled.test.ts` (page-ui and preview from the packaged layout).
- [ ] Phase 5 · Security hardening (1.5 / 2): bridge fuzzing, permission matrix, exfiltration tests, Marketplace v2
  inspection report field `components.ui`, independent security review.
  - [x] Bridge fuzzing: `tests/contract/app-bridge-fuzz.test.ts`. It found that a request with an unknown field got no
    answer; fixed.
  - [x] Permission matrix: `tests/e2e/application-permissions.test.ts` in `test:plugins`. OEP and the SDK preview
    must agree for every page method.
  - [x] Exfiltration probes: already in `application-ui-browser` (phase 1).
  - [ ] Marketplace v2 inspection field `components.ui = { pages, files, bytes, bridge }`, on the marketplace contract
    branch.
  - [x] Independent security review of the branch, by someone other than the implementer. Done 2026-12-12: 2 high,
    2 medium, 2 low findings.
  - [x] Fix the security review findings (2026-12-12, DECISIONS 「Self-contained Applications: security review
    fixes」): OEP's own confirmation before `nav.external` and the reader (reader builder-only) and no loopback address
    in the browser; Knowledge Server certificate trust only through OEP's dialog (per-action field allowlist,
    fingerprint and origin from the adapter); pdf.js upstream scan bound to the two files and their pdfjs-dist SHA-256;
    rate limits on `jobs.start`, `ui.download`, `secrets.*` and one secret dialog at a time; `secrets.clear`;
    `viewer.set` prototype keys and file size; required ids in host methods; a failed frame is removed. Tests:
    `tests/contract/app-bridge.test.ts`, `release-scan.test.ts`, `kb-sources.test.ts`, `kb-marketplace.test.ts`,
    `tests/e2e/application-ui-browser.test.ts`, `application-permissions.test.ts`.
  - [ ] Follow-up: decide whether a page may open `blob:` child frames on the desktop (CSP allows `frame-src blob:`, the
    desktop navigation lock refuses them; no first-party page uses one). See the same DECISIONS entry.
- [ ] Release integration (1 / 1): release notes, upgrade and rollback e2e, screenshots.
  - [x] Release-note text, below, to merge into `docs/releases/1.0.60.md` (that draft is not in this branch).
  - [x] Screenshots from the e2e runs (`OEP_APPLICATION_UI_SCREENSHOTS`).
  - [x] Release scan and determinism: pdf.js ships as vendor files, and the first-party packages are scanned entry by
    entry (DECISIONS 2026-12-12 「Builder page: reproducible build…」).
  - [ ] Full release gates with install and upgrade, on the integrated main.
- [ ] Before 1.0.62: move the builder modules into `plugins/shared-ui`, remove the legacy builder, and port the
  kb-sources, bi-plugin and bi-ocr suites to the frame (the legacy test packages go away).

Release-note text (zh-TW) for 1.0.60:

> **知識庫與 BI 知識建置頁改由應用程式自己提供。** 「知識庫」應用程式 1.2.0 與「BI 知識」1.9.0 自帶建置頁，
> OEP 會在與工作台隔離的框中顯示它，畫面與操作和之前相同（含 ⚙ 連線設定、Git 權杖改由 OEP 的密鑰輸入視窗設定）。
> 之後建置頁的修正只要匯入新版應用程式即可，不必等 OEP 更新。仍安裝舊版（知識庫 1.1.x、BI 1.8.x 以前）時，
> OEP 1.0.60 與 1.0.61 會繼續顯示原本的建置頁，並提示可以更新；1.0.62 起只支援新版。
> **開發者：** `oep-app new page-ui` 建立含自己頁面的應用程式範本，`oep-app preview` 可在瀏覽器中以模擬的
> OEP 預覽頁面，說明文件主題：`application-development`。
- [ ] Phase 6 · After 1.0.60: remove the legacy builder in 1.0.62 (kept in 1.0.60 and 1.0.61, Q2); Application source kinds
  (Q5); pipeline steps as Application flow (Q4).

## 2026-12-11 · 1.0.60 integration (owner decision: one combined release)

OEP 1.0.60 = the Teams fixes already on main + the reviewed branches below + self-contained Applications (next). Merged
into local main with `git merge --no-ff`, in this order (not pushed):

- [x] `9ee95c0` t3/api-wait-for-pairing · `41e4e5c` t3/codex-workspace-routing · `430b914`
  t3/kb-server-connection-settings-2 · `b567881` t3/workflow-run-panel-fixes · `071aaef` t3/sales-interview-bot ·
  `cd5f481` t3/chat-message-cards · `f9d3302` t3/marketplace-client-v2 · `92d5a44`
  t3/application-self-contained-ui-design.
- [x] Conflicts: DECISIONS/TASKS append-only (both kept); `package.json` `test:e2e:browser` (every side's new file kept:
  pairing-wait, sales-interview, chat-cards, share-packages); `apps/web/src/api.js` (both `waitForPairing` and
  `uploadWithProgress` kept, and the upload now waits for pairing like `request()`); `apps/web/src/capabilities.js`
  (installed Workflow cards keep Run and View and gain 匯出 and 上傳到市集; drafts keep one button plus those two);
  `docs/HANDOFF.md` took the newer Marketplace state.
- [x] Follow-ups: `ab57668` replaces a test machine name brought in by the sales-interview branch; `f2d0222` refreshes the
  Workflow run panel screenshots; `ea8f6b2` records the owner answers for self-contained Applications (design §8.1,
  DECISIONS); `147d077` writes out the Knowledge Server error message keys (the KB branch failed `web-i18n` on its own).
- [x] Gates on `147d077`: lint, typecheck, scan (2268 files, 0 hits); `test:knowledge` 49/49; `test:e2e:teams` 32/32;
  browser files touched by these branches: pairing-wait 1/1, sales-interview 1/1, chat-cards 5/5, share-packages 3/3,
  workflow-run-panel 3/3, capability-files 3/3; `test:share-platform` 28/28, `test:capability-files` 13/13.
- [x] Owner decision 2026-12-12 (branch `t3/integration-test-fixes`): the Gateway default Workflow grant also applies
  after a remove and reinstall and to Workflows started by Application events; Workflows that change something still
  wait for the owner's approval. No product change was needed; `agent-ledger` and `plugin-events` now expect the default
  and also check that an explicit off (`enabled=0`) refuses the event start and that a write Workflow waits for (and
  respects a refusal of) the owner's approval. [Decision](DECISIONS.md#2026-12-12--the-gateway-default-workflow-grant-also-covers-reinstalls-and-application-event-starts-owner-decision-branch-t3integration-test-fixes)
- [x] `tests/e2e/kb-sources.test.ts` Marketplace test, `en` half (branch `t3/integration-test-fixes`): not the sign-in or
  ⚙ flow. The attached page's `<picture>` sometimes chose no source, because the sandboxed preview frame parsed its
  document before it had a size and never chose again (product, `apps/web/src/document-preview.js`). The frame now gets
  its document after layout. Before: 4 of 4 runs failed under a parallel large-plugin test; after: 6 of 6 passed (4
  under the same load). [Decision](DECISIONS.md#2026-12-12--html-previews-get-their-content-after-the-frame-has-its-size-1060-integration-flake-branch-t3integration-test-fixes)
- [x] `test:e2e:agent-plugins-large` 130 MB memory check (branch `t3/integration-test-fixes`): a measurement problem, not
  a leak. One `gc()` left dead buffers counted while V8 swept them in the background (all 5 failing integration runs
  read exactly 87 MiB with no collection during the install); the check now collects twice, limits unchanged. The
  test's folder removal also failed with EPERM because Edge helper processes kept its profile open; it now ends them
  first. After: 12 of 12 runs passed, all 0 MiB kept. [Decision](DECISIONS.md#2026-12-12--large-plugin-memory-check-measure-after-the-background-arraybuffer-sweep-1060-integration-flake)
- [x] Gates on `t3/integration-test-fixes`: lint (1276 files), typecheck, scan (2288 files, 0 hits), `npm test` 1427/1429
  (2 skipped, 0 failed); `kb-sources` 7/7, `bi-plugin` 15/15, `assistant-project-browser` 1/1 (HTML previews);
  `web-browser.test.ts` still stops at "body summary contains English UI text: workbook", the same without this branch's
  preview change (known main failure, fixed on `t3/green-gates`).
- [x] Seen once under heavy load: `tests/contract/share-package-transfers.test.ts` timed out waiting for the submission
  (46 s) during `npm test` while a browser test loop ran; 3 of 3 alone and the next full `npm test` passed. Fixed on
  branch `t3/share-transfers-flake` (section below).
- [ ] Already failing on main before the merges: `test:telegram` 8/9 (conversation handoff text in the specialist
  session; same result on `12f0a2e`). Known browser failures (composer-assistant-settings, web-browser line 423,
  doctor-self-service, busy-notice) are being fixed on `t3/green-gates`; the full `test:e2e:browser` was not run.
- [x] Merged since: the running bar (`255892a`), `t3/green-gates` (`33d0fe6`), self-contained Applications (`359193f`,
  after an independent re-check: ready). Full `npm test` on main after the Applications merge: 1451 of 1454 passed,
  2 skipped, 1 failed only because the test data folder path was too long for Windows (`kb-server` Git refs past
  260 characters); with a short `OEP_DATA_DIR` that file passes 10/10.
- [x] Older Marketplace (no contract v2, features 404): 上傳到市集 now says the Marketplace does not take that kind yet
  (was a sign-in hint); Skill install and installed items unaffected. Tests: `share-platform-items.test.ts`,
  `share-packages-browser.test.ts` ("older Marketplace").
- [x] Release notes `docs/releases/1.0.60.md` cover the whole combined release.
- [ ] Next: `test:telegram` and the full `test:e2e:browser` again, then build 1.0.60 and the install/upgrade gates
  (including an upgrade from 1.0.59).

## 2026-12-11 · Green gates after the 1.0.59 rebuild (branch `t3/green-gates`)

Fixes the failures listed under "Rebuild from main `0c94e6d`". Each case was checked against DECISIONS. A test was updated only where the product changed on purpose.

- [x] `test:telegram` paired-channel test: the in-memory helper cannot resume a native session, so since `efa6a2d` its second turn gets the conversation handoff (DECISIONS 2026-12-07 「Share conversation memory」). The test asserts the handoff and the unchanged current message.
- [x] `composer-assistant-settings`: without a session the composer belongs to Main (`cc766fc`), so the gear is enabled and opens Main's settings. A conversation keeps its own model choice (DECISIONS 2026-12-07 「Store picker choices with the conversation」), so the test switches it with the conversation's model choice.
- [x] `web-browser.test.ts` (it stopped at line 423, so later steps had drifted):
  - product: the default send-mode options in Settings → turn limits now follow a language switch (they were cloned without their language binding);
  - product: after Esc or Cancel on the delete question, focus returns to the conversation's ⋯ button (the dialog's own focus restore overrode it since `db8e836`);
  - test: the zh-TW check accepts the product names LLM Gateway and Antigravity and the composer's Gateway offline notice; workbooks and CSV open in the sheet view without a browser link (DECISIONS 2026-12-02); the wizard has a fourth choice group, plugins (`792536e`); the helper checks after the layout loop use the wide layout; the sign-in fixture can keep a Gemini key in memory (opt-in, as `03eedf4` shows the key field only with a credential store).
- [x] `doctor-self-service`: the proposal kind is `application` (owner decision 2026-12-08, `7800b51`). The test now waits for the `applied` record instead of the project folder, which appears mid-request.
- [x] `opencode-recovery-browser` busy notice: the ready check after reload also matched the old page. The old page is now marked first. Before: 2 of 8 runs failed with the same error; after: 8 of 8 passed.
- [x] `test:e2e:prompt-budget`: owner chose (A) on 2026-12-11; baseline re-measured (system 3,491, tools 2,087, total 5,714), 1/1. Gemini review of this branch: ready; its LOW note (the 390 px sign-in check ran at 1440 px) fixed, `web-browser` 1/1.
- [x] Verified on `t3/green-gates`, each suite with a fresh `OEP_DATA_DIR` under `%TEMP%`: lint (1238 files), typecheck, scan 0 hits (2186 files), `npm test` 1372/1374 (2 skipped, 0 failed), `test:telegram` 9/9, all 27 `test:e2e:browser` files run alone (all pass).

## 2026-12-12 · `web-browser` after the 1.0.60 integration (branch `t3/web-browser-after-integration`)

On main `8df80fe`, `tests/e2e/web-browser.test.ts` stopped at "body summary contains English UI text: workbook". Each case
checked against DECISIONS; product text fixed, the checker widened only for one product name.

- [x] Cause 1 (from `t3/chat-message-cards`, DECISIONS 2026-12-11 "Chat message cards" §1): the one-line tool row showed
  the tool name minus `oep_` with spaces ("workbook write"), English in zh-TW. Product: OEP's 59 broker tools
  (`brokerToolNames`) now have catalogue names in en and zh-TW (`chat.tool-label-*`, written out in `app.js`); MCP and
  other tools keep their own names. A Workflow card without a Workflow offer shows that name instead of "Workflow
  workflow run". `chat-cards-browser` expectations updated (they asserted the English "knowledge ask" in zh-TW).
- [x] Cause 2 (from `t3/sales-interview-bot`): zh-TW `agents.template-sales-interview-help` said "Gateway 助理"; now
  閘道智能體 (the zh-TW term in `outlook.help`). The checker accepts 「Sales 筆記」 in that line only: it is the name of
  the knowledge base the assistant saves to (`chat.ts` `vault: 'Sales 筆記'`).
- [x] `web-browser.test.ts` then ran to its end with no further drift.
- [x] Verified (fresh `OEP_DATA_DIR` under `%TEMP%` per file): lint (1276 files), typecheck, scan 0 hits (2288 files);
  all 32 `test:e2e:browser` files run alone pass (`agent-path-card-browser` and `context-manifest-browser` need the data
  folder to exist first). `npm test` 1429: 1424 pass, 2 skipped, 3 fail: the two known agent-ledger / plugin-events
  cases (owner decision above) and `agent-terminal` "a folder terminal releases the writer only after its detached child
  is gone" (EPERM removing its temp folder under full-suite load; 5 of 5 alone).

## 2026-12-12 · `share-package-transfers` slow and flaky under load (branch `t3/share-transfers-flake`)

- [x] Cause (product): every read of the upload journal `uploads.json` started the Windows file probe (Python, via
  `spawnSync`), blocking the event loop. Listing uploads, the auto-resume tick and each chunk read it, so the upload
  spent most of its time waiting on process launches (requests took 10–200 ms, the gaps between them 200–1000 ms).
- [x] ~~Fix: `ShareStorage` answers a read of an unchanged state file (same device, file index, size and times as when
  this process wrote or fully checked it) from memory; a changed or replaced file gets the full check.~~ Replaced (next
  items): a review showed a hard link or a parent junction made within one timestamp tick skipped the check.
  [Decision](DECISIONS.md#2026-12-12--share-platform-state-files-unchanged-files-are-answered-from-memory-1060-integration-flake-branch-t3share-transfers-flake)
  New `tests/contract/share-storage.test.ts` (fails without the fix). Test timeouts and assertions unchanged.
- [x] Verified (fresh `OEP_DATA_DIR` under `%TEMP%` per run): the file alone 5 of 5 passed in 9.1, 9.4, 9.5, 9.5 and
  9.1 s (before: 23–138 s, 1 of 3 failed alone); `npm test` twice, 1431 tests each: 1429 pass, 2 skipped, 0 failed
  (447 s and 448 s; inside them the upload case took 12.3 s and 14.6 s, the file 33 s and 39 s; no agent-terminal
  EPERM seen); lint (1277 files), typecheck, scan 0 hits (2289 files).
- [ ] Still a probe per journal write and two per `folder()` call (each chunk); left on purpose (they check paths that are
  used). Their share of the 12–15 s upload case under full-suite load was not measured separately.
- [x] Redesign after review (commit `7cfadc0`): this process's copy of each state file is the state. One load through
  the full check per `ShareStorage`, reads never touch the disk, every write still checks the folder; adapters of one
  folder share the copy. Only the launcher holding the data folder's pipe lock writes these files (writer analysis in
  [the correction](DECISIONS.md#2026-12-12--correction-share-platform-state-is-held-by-this-process-not-cached-by-file-version-branch-t3share-transfers-flake)).
  `share-storage.test.ts` now covers the review's hard-link and parent-junction cases (both run here, none skipped; all
  3 cases fail on ed95d30 and on the code before it).
- [x] Verified (fresh `OEP_DATA_DIR` under `%TEMP%` per run; host busy with other agents, 37 node / 27 Python
  processes): the file alone 5 of 5 passed in 41.0, 36.0, 23.9, 13.7 and 12.7 s; back to back on the same load, probes
  91 / 91 / 237–240 and 9.2–9.6 s / 9.3–9.5 s / 21.1–22.4 s (new / rejected cache / original). `npm test` twice, 1433
  tests each: 1431 pass, 2 skipped, 0 failed (479 s and 466 s; the file 45 s and 37 s inside them). Lint (1278 files),
  typecheck, scan 0 hits (2290 files).
- [ ] The remaining 91 probes (writes and `folder()` checks, ~7 s of the 9 s file) still block the event loop; an
  asynchronous probe is a possible follow-up.

## 2026-12-12 · Release 1.0.60 (combined: Teams fixes, the former 1.0.60/1.0.61 batch, self-contained Applications)

- [x] Built from main `10af5d1` with `npm run build:desktop -- 1.0.60 --company-config <company gateway file outside the
  repository>` ("company config: present/valid"; 128 binaries, all allowlisted; secret scan passed). Release note:
  [1.0.60](releases/1.0.60.md).
- [x] Gates on main (fresh short `OEP_DATA_DIR` under `%TEMP%` per run, `ELECTRON_RUN_AS_NODE` unset): lint, typecheck,
  scan 0 hits; `npm test` 1451/1454 (2 skipped; 1 failed only from a data folder path past 260 characters, the file
  passes 10/10 with a short path); `test:telegram` 9/9; the full `test:e2e:browser` 35/35 files (build-plan reload race
  fixed in `10af5d1`); `test:install` 1/1, `test:upgrade` 9/9 against `dist/OEP-1.0.60-windows-x64-desktop.zip`;
  `test:plugins` 32/32 with `OEP_PREVIOUS_REF=aa80e76` (the installed 1.0.59 → 1.0.60 and rollback).
- [x] Artifacts in `dist/` (unsigned; 8237 installed files):
  - `OEP-1.0.60-windows-x64-desktop-setup.exe` — 476,582,099 bytes, SHA-256 `cec95f97bc5d81e5bea66058875aa12a772e991d0dadc95b375251b39da4b09a`;
  - `OEP-1.0.60-windows-x64-desktop-company-setup.exe` — 476,582,302 bytes, SHA-256 `2c84ab7a1e89ad2aeb5cdb00a59b08f1c9de5dacc32afde6c0cc003c06424b68` (internal distribution only);
  - `OEP-1.0.60-windows-x64-desktop.zip` — 930,612,016 bytes, SHA-256 `13896879d7d972856bef975cad313992dcc307f3b69c2b0f237d91f2efe20ab4`;
  - `plugins/Knowledge-Base.oepapp` (1.2.0) — 3,531,677 bytes, SHA-256 `6b5896bcdf7962a62d477293d676569c3982bb008422ca2e2b4ceb010f2ebbcd`;
  - `plugins/BI-Knowledge.oepapp` (1.9.0) — 3,530,422 bytes, SHA-256 `4a4574ea8861c8b781810fc6ef4523100c20ca86fd1bf372b27aee83a4799231`.
- [ ] Owner: install on the company test PC over 1.0.59, update both Applications 「從檔案更新」, and run the live
  checks (Teams with the desktop app open, group and meeting chats, search with and without results; Knowledge-Base and
  BI Knowledge builder pages; Knowledge Server ⚙ settings; the sales interview assistant; chat cards 「執行」; the
  running bar).
- [x] Company test PC (2026-12-12, by a remote agent at the owner's request; files copied over SSH, sizes and SHA-256
  verified): upgrade 1.0.59 → 1.0.60 OK (about 10 min, backup 303 s, backup check 149 s); 知識庫 1.1.1 → 1.2.0 and
  BI 知識庫 1.6.5 → 1.9.0; builder pages, ⚙ panel, sales interview assistant, chat card 「執行」 and the running bar pass;
  Teams search (results and none) and a group chat read pass.
- [ ] ~~Owner: publish 1.0.60~~ Held: ships together with 1.0.61 (owner decision 2026-12-12, DECISIONS).

## 2026-12-12 · Release 1.0.61 (fixes from the 1.0.60 company test PC check)

- [x] Teams: `teams-layout-unrecognized` on listing chats and on reading a meeting chat. Read the `detail.missing` of
  those failures from OEP's logs and take a structure-only probe of the live chat list and a meeting chat (no content).
  Done 2026-12-12 on branch `t3/1061-teams-live-fixes` (DECISIONS "Teams start-up, system rows and empty list times"):
  the list waits for the app bar drawn after the shell; system rows are read as events (time only from checked message
  ids); empty list times are said to be unknown; image/emoji-only messages are marked. Owner live re-check on the company
  test PC after the 1.0.61 build is still to do.
- [x] Gateway settings after the upgrade show 「此 Gateway 沒有原本的預設模型。請檢查並確認新的預設模型。」: the
  default model should survive an upgrade. The first catalog read after a connection change now keeps the saved default
  when the Gateway still serves it (`t3/1061-field-fixes`, DECISIONS 2026-12-12 "Release 1.0.61 field fixes").
  Open (owner): an upgrade re-applies the company `oep-gateway.json` models to the Built-in Gateway.
- [x] The running bar says 「主智能體執行中…」 while another agent (業務訪談) answers. It now names that agent
  (「{name}執行中…」); Main keeps its texts.
- [x] A PowerShell block gets 「這段指令出自讀取外部內容的回覆」 in a turn that read nothing external. OEP's own help,
  diagnostics, secret entry and proposal state no longer count as external content.
- [x] The Knowledge-Base builder's tab strip is labelled 「BI 知識庫檢視」. Now 「知識庫檢視」 / "Knowledge Base views"; the
  page code of both Applications changes (version bump left to the release).
- [x] Application versions: Knowledge-Base 1.2.1, BI Knowledge 1.9.1 (`56a0ca5`; 1.2.0/1.9.0 are on the test PC).
- [x] The main agent defaults to Claude Code, which has no Teams tools; Teams needs a Gateway model. Owner decision
  2026-12-12 (「好加上提示」): a Teams question in a conversation without the Teams tools gets a hint to switch to a
  Gateway model. Done 2026-12-12 on branch `t3/1061-teams-helper-hint` (DECISIONS "A Teams question on an external
  helper gets OEP's "needs a Gateway model" note"): OEP's own note under the helper's reply in desktop chat and a line
  under the Telegram reply; 「讀取 Teams」 off keeps the existing off text. Owner check on the company test PC after the
  1.0.61 build is still to do.
- [x] `npm test` left about three visible console windows (Antigravity sign-in tests under Windows Terminal). Owner
  decision 2026-12-13 (option 1): tests create the sign-in console without a window; real sign-in unchanged. Done
  2026-12-13 on branch `t3/1061-hidden-signin-console` (DECISIONS "Tests create the Antigravity sign-in console without
  a window"); verified 0 new windows after the Antigravity tests.
- [x] Build and gates (2026-12-13, main `2c3c848`): lint, typecheck, scan 0 hits; `npm test` 1467/1469 (2 skipped, 0
  failed); `test:e2e:teams` 42/42; `test:telegram` 9/9; `test:e2e:browser` all files pass (the build plan reload race
  fixed in `9b76b68`); `test:install` 1/1, `test:upgrade` 9/9 against `dist/OEP-1.0.61-windows-x64-desktop.zip`;
  `test:plugins` 32/32 with `OEP_PREVIOUS_REF=aa80e76` (the Applications migration test needs the pre-Applications
  release; the 1.0.60 ref does not apply). Release notes: `docs/releases/1.0.61.md`. Artifacts:
  - `OEP-1.0.61-windows-x64-desktop-setup.exe` — 476,583,262 bytes, SHA-256 `7cb38cb84a639b511e172ba7883e61c5023aa89e9de91924a3b1fabb2c4932eb`;
  - `OEP-1.0.61-windows-x64-desktop-company-setup.exe` — 476,583,463 bytes, SHA-256 `be0cf539c1e55d855a10203cd616a7643c0d6e7b70a98768b189d8a861605516` (internal distribution only);
  - `OEP-1.0.61-windows-x64-desktop.zip` — 930,646,650 bytes, SHA-256 `748d655091f9f1049c6c4999874f887654bf6c0dd95faf68f6ffa18890a3ba14`;
  - `plugins/Knowledge-Base.oepapp` (1.2.1) — 3,532,297 bytes, SHA-256 `cd09549268215865826e741a70277bec3a84b0a99ae4413538f0edfa79d32237`;
  - `plugins/BI-Knowledge.oepapp` (1.9.1) — 3,531,042 bytes, SHA-256 `d1d90397b7eb55f7189fc31c8c2ada26b906b959d9bdf869ff699265d781c190`.
- [x] Company test PC check of 1.0.61 (2026-12-13, remote agent; files over SSH, sizes and SHA-256 matched): upgrade
  1.0.60 → 1.0.61 exit 0, header v1.0.61, Applications 1.2.1/1.9.1. Pass: Gateway default kept; first Teams chat list
  call after Edge start (20 chats, no `teams-layout-unrecognized`); meeting chat (17 rows, 10 events, all with times);
  older group history (37 days back, no error); the Gateway note under a Claude Code reply; 「業務訪談執行中…」 in a
  conversation with that agent; Knowledge-Base tab label. No false external-content note on a Gateway turn. A Claude Code
  turn that read nothing still shows the note: by design (2026-12-11 review: OEP cannot see what a helper read, so a
  helper's reply counts as external). Seen, not a 1.0.61 fault: the main agent answered a 業務訪談 request itself instead
  of handing it over; the model once sent a Teams `range` value that is not allowed and retried with a start date.
- [ ] Knowledge server from the company test PC (2026-12-13): connection timed out. The development PC's knowledge server
  serves only on its Wi-Fi address and its firewall rule allows Domain/Private only, while the wired company network is
  Public; the test PC reaches neither address. Not an OEP fault (the message named the cause). Owner decision 2026-12-13
  (company Wi-Fi is unreliable): move it to the wired address. No product change: an administrator runs a script that
  stops the service, edits `OEP_KB_LAN_HOST`/`OEP_KB_LAN_ORIGIN` in the service settings (backup kept), runs
  `kb-server cert renew`, lets the firewall rule accept the Public profile on that address only (remote ranges stay
  private), starts the service and checks `/v1/info`. Done 2026-12-13 by the owner: the first script stopped at the
  firewall address step (it piped the rule, not its address filter, into `Set-NetFirewallAddressFilter`; fixed), leaving
  the service stopped; a finishing script set the address filter and started it: listening on the wired address,
  `/v1/info` 200, rule profiles Domain/Private/Public. Certificate renewed (fingerprint given to the owner). Test PC
  end-to-end check running.
  Ask IT for a fixed wired address. Serving Wi-Fi and wired at once would need several addresses, certificate names and
  ticket audiences (a product change, not wanted now).
- [x] Release 1.0.61 to colleagues: owner approved 2026-12-13. Internal folder (outside the repo) holds the company setup,
  the two Applications, the release notes and SHA256SUMS; the owner hands it out.

## 2026-12-13 · Release 1.0.62

- [x] Main answered a 業務訪談 request itself instead of handing it over (company test PC, 1.0.61). Cause: the template
  turns delegation to 業務訪談 off, so Main's listing never named it, and a Claude Code conversation got no note for
  「請業務訪談幫我…」. Main now names the assistant and replies with a link that opens its conversation (the interview
  must run there to ask follow-up questions and save after the owner's yes); delegable assistants named in a message get
  an explicit hand-over instruction. Done 2026-12-13 on branch `t3/1062-sales-interview-handoff` (DECISIONS "Main points
  the owner to 業務訪談 instead of answering in its place"). Owner check on the company test PC after the 1.0.62 build is
  still to do (Claude Code and Gateway Main).
- [x] A renewed Knowledge Server certificate could not be trusted from the GUI (company test PC, 1.0.61, Knowledge-Base
  1.2.1 / BI Knowledge 1.9.1): 「伺服器憑證已更換」 with no fingerprint and hidden buttons in ⚙ and in 匯入快照或訂閱. Cause:
  Electron's BoringSSL refuses Gitea's self-signed leaf as its own trust anchor, so the first, pinned `/v1/info` failed
  and was reported as a changed certificate without a fingerprint. OEP now checks a trusted leaf byte for byte itself,
  every certificate failure offers the presented fingerprint plus the previously trusted one, and OEP's frame dialog
  shows both. Knowledge-Base 1.2.2 and BI Knowledge 1.9.2. Done 2026-12-13 on branch `t3/1062-kb-cert-change-trust`
  (DECISIONS "A renewed Knowledge Server certificate shows its fingerprint…"). Owner check on the company test PC after
  the 1.0.62 build and the two Application imports is still to do.
- [x] Review of the certificate fix (Gemini): nothing blocking. Fixed: failures of a trusted leaf map as pinned (the
  subscription Reconnect button shows again), the checked socket keeps an error listener until the request takes it,
  TLS renegotiation is disabled after the check, and the Electron test asserts the exit code and that a different leaf
  is refused with a synthetic token unsent. Not applied: `agent: false` next to `createConnection` (Node would then
  ignore `createConnection` and open its own connection; confirmed in the re-check). Re-check: nothing blocking.
  Merged 2026-12-13 (`0c5c1c8`); release notes `docs/releases/1.0.62.md` (`da43c67`).
- [x] Build and gates 2026-12-13 (company build, main `da43c67`): lint, typecheck, scan 0 hits, full `npm test` 1473
  pass / 0 fail / 3 skipped (on the branch at the merged content), kb-marketplace contract 17/17 with
  `OEP_TEST_ELECTRON` set to the shipped Electron runtime (both the accepted and the refused leaf), `test:e2e:kb-sources`
  7/7, `test:e2e:application-builders` 4/4, release determinism 1/1, `test:install` 1/1, `test:upgrade` 9/9,
  `test:plugins` 32/32 (`OEP_PREVIOUS_REF=aa80e76`). Artifacts (SHA-256):
  - `OEP-1.0.62-windows-x64-desktop-setup.exe` e3d6023b99aee0e73d36082ad6ef2012ac23a6236ea144f04f8d6f3dcf51a753
  - `OEP-1.0.62-windows-x64-desktop-company-setup.exe` e103cb5e6b29bfb53dfc077644b8a507dde9cba2c236637edc67517c28b9011b
    (internal distribution only)
  - `OEP-1.0.62-windows-x64-desktop.zip` ba4be3a70717e92b2100782dd56bda18a3df2d0fcabe84837dd2b7cae29ff046
  - `Knowledge-Base.oepapp` 1.2.2 ea60b0788545dee48815fb21c1c937dd638e2a9ee9b58a1b7edfe3fcb7d49a67
  - `BI-Knowledge.oepapp` 1.9.2 4968ae862026beb6fe67cf4a383b9171a17f3008cea0913c18ec05939619cd78
- [ ] The legacy builder removal planned for 1.0.62 (Phase 6 above) did not ship in 1.0.62: Knowledge-Base 1.1.x and
  BI Knowledge 1.8.x builder pages still work, and the release notes say so. Owner decision on the release that removes
  them is open.
- [ ] Company test PC with 1.0.62: upgrade, import Knowledge-Base 1.2.2 and BI Knowledge 1.9.2, then the Knowledge Server
  end-to-end check (connect and trust the renewed certificate, new knowledge base, convert / ingest / validate, push,
  branch) and the 業務訪談 hand-off check (Claude Code and Gateway Main).

## 2026-12-13 · Next after 1.0.63 Connectors: evaluate a swappable agent harness (owner request)

- [ ] After the Connectors branch (`t3/1063-connectors`) is reviewed and merged: evaluate an OEP version whose agent
  harness (today OpenCode for Gateway turns, with Claude Code / Codex / Gemini / Cursor as external helpers) can be
  swapped behind one interface. Claude Code (Fable) and Codex (astra) each propose independently, then critique each
  other's proposal; the agreed conclusion and the open disagreements go into a design document on a new branch
  (plan only, no implementation) for the owner's decision.

## 2026-12-13 · Company test PC results for 1.0.62

- [x] Upgrade 1.0.61 → 1.0.62 and Applications Knowledge-Base 1.2.2 / BI Knowledge 1.9.2: pass (files verified by size
  and SHA-256, data and Gateway kept).
- [x] 業務訪談 hand-off: pass with Main on Claude Code and on a Gateway model (Main gives the link, the link opens the
  assistant's conversation, nothing saved).
- [x] Knowledge Server connect: the certificate step now passes (no certificate prompt was needed). The next step
  failed: `POST /v1/auth/marketplace` answered 401 「A valid member token is required.」 (`service-marketplace-session`).
  Cause: the Knowledge Server service on the development PC still runs the 2026-12-07 bundle, before Marketplace
  sign-in (2026-12-08), and its service settings lack `OEP_KB_MARKETPLACE_ORIGIN` / `OEP_KB_MARKETPLACE_FINGERPRINT`
  (the open ops item above). Not an OEP fault. Re-running the install script would reset the firewall rule to
  Domain/Private and undo the wired-network move, so a focused update script (outside the repo) replaces only the
  bundle and helpers, adds the two settings, keeps data, certificate and firewall, and checks the sign-in route.
- [x] Owner (administrator) ran the update script; the knowledge server checks were rerun on the company test PC
  (2026-12-14, OEP 1.0.62, GUI only, two synthetic files): connect, new knowledge base on the service, convert 2/0/0,
  ingest (about 53 s), review → publish v1, save to source → commit → push, branch on the service: all pass.
  Validation had no benchmark questions (「未設定基準題目」), so nothing was validated.
- [ ] 1.0.63 knowledge-base follow-ups from that run (fixed on branch `t3/1063-kb-field-fixes` except the first;
  root causes in DECISIONS "Knowledge-base field fixes from the 1.0.62 SOP run"; not pushed, not merged):
  - [x] publishing does not update the service: after 「已發布」 the user must still press 「將已審核版本儲存至來源」,
    「提交」 and 「推送」. Owner decision 2026-12-14: 發布 also saves, commits and pushes for an OEP knowledge service
    source; a plain Git source gets a not-yet-pushed hint. Done on branch `t3/1063-publish-push` (DECISIONS
    "發布 also pushes a knowledge base kept on an OEP knowledge service"; not pushed, not merged). Gates 2026-12-14:
    lint, typecheck, scan 0 hits; `npm test` 1485/1488 (3 skipped); application-builders 5/5; kb-sources 7/7 (the
    Marketplace test now presses 發布 and checks the subscriber received the pushed commit); bi-plugin 15/15;
    build:plugin:kb-sources and bi.
    Review follow-up 2026-12-14 (DECISIONS "發布 push review follow-up"): detached HEAD status, push-time and attachment
    races, knowledge-base switch during the push, Retry push while busy, build switch. Gates: lint, typecheck, scan 0 hits;
    `npm test` 1486/1489 (3 skipped); application-builders 5/5; kb-sources 7/7; bi-plugin 15/15; build:plugin:kb-sources.
  - [ ] Field check (company test PC, Knowledge-Base 1.2.3 built from `t3/1063-publish-push`): 發布 on a knowledge base on
    the OEP knowledge service ends with 「已推送至知識庫伺服器（分支 …，提交 …）」 and a subscriber receives it; 重試推送
    after signing out of the Marketplace or unplugging the network; the 拉取 → 推送 message after another computer pushed
    first; a plain Git knowledge base shows the hint and does not push.
  - [x] right after 送審, the build page shows 「無法完成操作。」 under 發布 and 「開啟審核」 fails (「無法開啟這筆審核。」),
    while the main 審核 page opens the same review. The frame bridge refused review ids over 64 characters (they are 72).
  - [x] 「在服務上建立分支」 only appears in the 建立新知識庫 form with Git mode 「複製儲存庫」, not with the selected
    knowledge base; its expander is not reachable by pointer automation (keyboard works). Now also in 建置來源; a real
    button with `aria-expanded` in both places.
  - [x] 服務上的知識庫 defaults to another knowledge base instead of the new one (risk of branching the wrong one).
  - [x] ingest says 「1 張可送審、1 張需處理」 but review shows one card. Counts are distinct cards; the text says that
    cards needing attention are submitted only once fixed.
  - [x] an empty benchmark should show as skipped, not pass silently (「已略過」).
  - [x] (SOP run, 2026-12-14) a benchmark with questions always answers 「模型無法使用」 (also with another model), and a
    failing benchmark blocks 送審; the only workaround is to remove all questions. Highest priority. The benchmark got no
    model unless 「使用模型提供轉換與評測建議」 was checked; it now always uses the configured model.
  - [x] 「請 AI 幫我修」 answers 「AI 找不到可以核對的修正建議」; only the manual 「從原文選取佐證」 path fixes a card. The AI
    saw only the first eight passages; it now gets the card's passage and the most relevant ones.
  - [x] two buttons named 「建立知識庫」 (the application menu entry and the form submit); the wrong one reloads the page and
    resets the source type. The submit is now 「建立此知識庫」.
  - [x] the top 知識庫 selector also defaults to another knowledge base. The new one is selected after creation, and
    the choice is remembered per source type. A selection made while the page was busy was dropped (stage buttons
    stayed disabled); it now loads once the page is idle.
  - Gates on the branch (2026-12-14): lint, typecheck, scan 0 hits; `npm test` 1482/1485 (3 skipped);
    application-builders 5/5; kb-sources 7/7; bi-plugin 15/15 (one earlier full run failed the Telegram test once, it
    then passed 4/4 alone and in the next full run); bi-extraction 7/7; help e2e 1/1; build:plugin:kb-sources and bi.
  - [ ] Field check on the company test PC with Knowledge-Base 1.2.3 / BI Knowledge 1.9.3 built from the branch: a
    benchmark with questions answers with the default model (box unchecked), 請 AI 幫我修 on a long source, 送審 →
    開啟審核 and the 發布 area, 在服務上建立分支 from 建置來源, both 知識庫 lists after creating a knowledge base, retake
    the changed SOP screenshots.
- [x] Knowledge-base SOP with 30 screenshots (internal, outside the repo), captured on the company test PC with a
  synthetic knowledge base; all seven steps done, benchmark only with the empty-question workaround. Retake changed
  screenshots after 1.0.63.
- [x] Minor (1.0.63): the Knowledge Server address field in ⚙ is empty again after leaving and reopening 建立知識庫.
  Fixed on `t3/1063-compact-builder-header`: the builder remembers the address used last (see below).
- [ ] The 1.0.62 fingerprint dialog was not exercised in the field (OEP already trusted the certificate). Covered by the
  Electron contract tests; a field check needs OEP without that trust and is optional.

## 2026-12-13 · 1.0.63 Connectors (能力 → 連接器, branch `t3/1063-connectors`)

- [x] Connectors for Gmail, Google Calendar, GitHub, Atlassian and Notion as presets on the remote MCP OAuth support;
  company `connectors` in `oep-gateway.json`; GitHub device flow with a public client ID in `config/connectors.json`;
  cards with 連線 / 重新登入 / 中斷連線 and the existing grant switches; help topics `connectors` and
  `connectors-admin`. DECISIONS "Connectors: 能力 → 連接器 …". Not pushed, not merged.
- [ ] Owner: create the company Google Cloud project and OAuth client (Desktop app; Gmail, Gmail MCP, Calendar and
  Calendar MCP APIs; Internal consent screen; the scopes in `docs/help/usage/connectors-admin.md`) and put
  `connectors.google.clientId` / `clientSecret` into the company `oep-gateway.json` for the company build.
- [ ] Owner: register OEP's GitHub OAuth App with "Enable Device Flow", put its client ID into
  `config/connectors.json` (replacing `SET-GITHUB-OAUTH-APP-CLIENT-ID`) or the company config, and approve it in the
  GitHub organization (plus the Copilot MCP server policy).
- [ ] Owner: build the company installer with the filled config (`--company-config`).
- [ ] Live checks after the values exist (company test PC): Gmail and Calendar sign-in with a company account (Desktop
  client accepted by Google's MCP servers, the account e-mail on the card, `search_threads` / `list_events` in a chat);
  GitHub device flow in the organization, and whether GitHub renews expiring tokens without the secret; Atlassian
  dynamic registration and a Jira search on the company site; Notion dynamic registration and a search; 中斷連線 for
  each; a public installer upgrade keeps `connector-clients.json`.
- [x] Gates on the branch 2026-12-13: lint, typecheck, scan 0 hits, full `npm test` 1478 pass / 0 fail / 3 skipped,
  `tests/e2e/connectors.ts`, `custom-mcp-oauth`, `custom-mcp-live`, `custom-mcp-remote`, `custom-mcp-browser` (after
  updating its stale button list for 匯出成檔案 / 上傳到市集), `test:e2e:help` 1/1.
- [ ] Pre-existing on main `7073665` (same failure on the unchanged commit, not caused by Connectors):
  `tests/e2e/custom-mcp.ts` sees a 598 000 ms timer ("No turn or reconciliation deadline is armed") and
  `tests/e2e/custom-mcp-probe.ts` gets 「無法確認測試程序已結束。」 instead of the credential message. Both stop
  `npm run test:e2e:mcp` before the later files.

## 2026-12-14 · 1.0.63 Compact builder header (owner request 2026-12-13, branch `t3/1063-compact-builder-header`)

- [x] 建立知識庫 top block: one header line (choices or their summary on the left; connection state, ⚙ and 展開/收合 on
  the right), 「專案 ▾」 menu on the view tab row, single-line stage chips with 自動執行, one thin progress line, no
  longer sticky. At 1366×768, Knowledge-Base goes from 338 / 313 px (expanded / collapsed) to 169 / 169 px, and BI
  Knowledge from 338 to 173 px. Nothing is covered after scrolling or focusing a stage. DECISIONS "Compact top block on
  the knowledge-base builder page …".
- [x] ⚙ Knowledge Server address shown again after leaving and reopening the page: the address used last is remembered
  per viewer when no connection was saved.
- [x] Knowledge-Base 1.2.3, BI Knowledge 1.9.3 (1.2.2 / 1.9.2 are on the company test PC). Not pushed, not merged.
- [x] Gates on the branch 2026-12-14: lint, typecheck, scan 0 hits, full `npm test` 1478 pass / 0 fail / 3 skipped,
  `test:e2e:application-builders` 4/4, `test:e2e:kb-sources` 7/7, `test:e2e:bi-plugin` 15/15 (needs `.phase0/assets` with the pinned OpenCode),
  `test:release:determinism` 1/1, `build:plugin:bi`, `build:plugin:kb-sources`, `build:plugin:legacy`.
- [ ] Company test PC: import Knowledge-Base 1.2.3 and BI Knowledge 1.9.3 and check the header on the laptop screen
  (collapsed and expanded), 「專案 ▾」 with a domain project, and the ⚙ address after leaving and reopening the page.

## 2026-12-14 · Release 1.0.63

Content since 1.0.62 (`git log da43c67..b3ab888 --first-parent`): 能力 → 連接器 (Gmail, Google Calendar, GitHub,
Atlassian, Notion), the compact Knowledge-Base builder header, the knowledge-base field fixes from the 1.0.62 SOP run, and
發布 pushing to the OEP knowledge service. Applications Knowledge-Base 1.2.3 and BI Knowledge 1.9.3 (manifests and the
built `.oepapp` files checked). Release notes `docs/releases/1.0.63.md` (`38c5956`).

- [x] Gates 2026-12-14 on main `38c5956` (fresh `OEP_DATA_DIR` per suite, `ELECTRON_RUN_AS_NODE` unset): lint, typecheck,
  scan 0 hits, full `npm test` 1486 pass / 0 fail / 3 skipped (1489; the known agent-terminal EPERM flake did not occur),
  `test:e2e:application-builders` 5/5, `test:e2e:kb-sources` 7/7, `test:e2e:bi-plugin` 15/15, `tests/e2e/connectors.ts`
  pass (no npm script; run with node, also part of `test:e2e:mcp`), `test:release:determinism` 1/1. The first
  kb-sources (0/5) and bi-plugin (0/1) runs failed only because `dist/plugins` lacked the built Applications
  (`Knowledge-Base-legacy.oepapp`, BI plugin); after `build:plugin:legacy`, `build:plugin:bi` and
  `build:plugin:kb-sources` both passed. Run the plugin builds before these two suites.
- [x] Builds: `build:plugin:bi`, `build:plugin:kb-sources`, `build:desktop -- 1.0.63` (public) and the company build
  with `--company-config` (company config present/valid; release payload scan and allowlist passed: 128 executables and
  libraries).
- [x] Release tests on the ZIP: `test:install` 1/1, `test:upgrade` 9/9, `test:plugins` 32/32 (`OEP_PREVIOUS_REF=aa80e76`),
  kb-marketplace contract 17/17 with `OEP_TEST_ELECTRON` set to `OEP.exe` extracted from the 1.0.63 ZIP.
- Artifacts (SHA-256, size in bytes):
  - `OEP-1.0.63-windows-x64-desktop-setup.exe` 8aecf2c815dc837d520da00259c38c09f315bac9438d45913f854df693b57786, 476651468
  - `OEP-1.0.63-windows-x64-desktop-company-setup.exe` 1750ca985c304f92c2810e566d16774575a847e3ca2d4d43e210847b2ebe28f4,
    476651669 (internal distribution only)
  - `OEP-1.0.63-windows-x64-desktop.zip` 4414b76d643a5a23018986946f5b6fc31a2130495de5fa3770e80a33fb7b6e89, 930902420
  - `Knowledge-Base.oepapp` 1.2.3 4f37cf50a5a3d6298289b2d884fc3615dfbd6f733189c8d9059b5e03981ab024, 3560686
  - `BI-Knowledge.oepapp` 1.9.3 67c35fef9a0d07ae6aa3f95c8894e8f0537769dc74ac1b1640e71d98e6acdab9, 3559431
- [ ] The company build does not yet carry connector client values (Google OAuth client, OEP GitHub OAuth App): Gmail,
  Google Calendar and GitHub cards say an administrator must set them up. A later build after the owner fills them in
  needs a new version number.
- [x] Field checks on the company test PC with 1.0.63 (2026-12-14, GUI only, synthetic knowledge bases):
  - [x] upgrade 1.0.62 → 1.0.63: hashes match, sessions, ⚙ address and account kept;
  - [x] import Knowledge-Base 1.2.3 and BI Knowledge 1.9.3;
  - [x] compact builder header: one 30 px selector line, block 168 px at 1440×900 (was ~338 px), scrolls with the page;
    with the right-hand panel open it wraps to two or three lines (~290 px);
  - [x] 建立此知識庫; the new knowledge base is selected in 知識庫 and 服務上的知識庫; card counts match review;
  - [x] benchmark: 已略過 without questions; with one question a real model answer, 1/1 (box unchecked);
  - [ ] 請 AI 幫我修: inconsistent: one knowledge base got 「AI 找不到可以核對的修正建議」, another a usable suggestion;
  - [x] 送審 → 開啟審核 from the build page opens the review;
  - [ ] 發布 from the build page pushes automatically (「已發布 v1，已推送至知識庫伺服器（分支 main，提交 …）」), but 發布
    from the review workbench (left menu 審核) does not push; 重試推送 not field-tested (no safe way to cut the network);
  - [x] 在服務上建立分支 from 建置來源;
  - [x] connectors page lists the five; Jira and Notion 連線 open the provider sign-in pages (cancelled, no sign-in).
- [x] 1.0.64 fixes from the 1.0.63 field check (branch `t3/1064-field-fixes`, see the 1.0.64 section below):
  - [x] publish from the review workbench must push like the build page (same `push-edition` path);
  - [x] 請 AI 幫我修 still sometimes finds no suggestion;
  - [x] after a cancelled connector sign-in the card says 未連線 but shows 中斷連線 and the agent switches;
  - [x] the connectors page shows a stale 「等待你在 GitHub 授權…」 although GitHub is not configured;
  - [x] card title 「Google Calendar」 is not translated (description says Google 日曆);
  - [x] after a successful push the local status says `ahead 1` (the remote-tracking ref is not updated);
  - [x] after creating a service branch, 「從服務上的分支」 defaults to the new branch instead of the knowledge base's branch;
  - [x] the compact header wraps to ~290 px with the right-hand panel open.

## 2026-12-14 · 1.0.64 field fixes (branch `t3/1064-field-fixes`, Knowledge-Base 1.2.4, BI Knowledge 1.9.4)

Root causes and choices: DECISIONS "1.0.64 fixes from the 1.0.63 field check". Not pushed, not merged.

- [x] 發布 on the workbench 審核 page saves, commits and pushes a knowledge base kept on an OEP knowledge service through
  the same `push-edition` action and shows the same line with 重試推送 (plain Git: the same hint). e2e: kb-sources
  "pushes a managed KB" publishes a second edition from the workbench against the synthetic knowledge server.
- [x] 請 AI 幫我修: the AI's quote is found when it differs only in formatting (CJK line breaks, full/half width, quotes,
  dashes, Markdown, case), in any passage shown, and mapped back to the exact source text; loosely wrapped JSON is read.
  Contract tests in `bi-repair-passages.test.ts`.
- [x] Connector cards: 中斷連線 and 可使用的智能體 only when connected or expired; titles localized (Google 日曆); the
  GitHub waiting text exists only while a device sign-in runs (`connectors.ts`, `issue-report-browser.test.ts`).
- [x] After a push the remote-tracking branch follows (`git status` in sync); 從服務上的分支 stays on the knowledge
  base's branch after 建立分支.
- [x] Builder header at a 900 px frame: Knowledge-Base 207 → 169 px expanded, BI Knowledge 211 → 173 px (asserted ≤ 180).
- [x] Knowledge-Base 1.2.4, BI Knowledge 1.9.4; help topics knowledge-build, knowledge-review, connectors.
- [x] Gates on the branch 2026-12-14 (fresh `OEP_DATA_DIR` per suite, `ELECTRON_RUN_AS_NODE` unset, Applications built first):
  lint, typecheck, scan 0 hits, full `npm test` 1488 pass / 1 fail / 3 skipped (1492; the failure was
  `project-terminal.test.ts` "an open terminal holds its project folder only while it runs a program", a terminal timing
  check untouched here; 14/14 when rerun alone), `test:e2e:application-builders` 5/5 (after fixing the new label
  assertion), `test:e2e:kb-sources` 7/7, `test:e2e:bi-plugin` 15/15, `tests/e2e/connectors.ts` pass, connectors contract
  tests 11/11, `issue-report-browser` 1/1, `test:e2e:help` 1/1.
- [ ] Field check with 1.0.64 on the company test PC: 發布 from 審核 pushes (and 重試推送 after a network or sign-in
  failure); 請 AI 幫我修 on the knowledge base that answered 「AI 找不到…」 on 1.0.63; Jira/Notion card after a cancelled
  sign-in; connectors page text with GitHub not configured; `git status` in the working copy after a push; the header
  with OEP's right-hand panel open.

## 2026-12-14 · Release 1.0.64

Content since 1.0.63 (`git log c66f6b0..f8aabc4 --first-parent`): the 1.0.64 field fixes above (發布 from the workbench
審核 page pushes; tolerant quote matching in 請 AI 幫我修; connector cards after a cancelled sign-in, no stale GitHub
waiting text, localized titles; remote-tracking branch updated after push/fetch; 從服務上的分支 keeps the knowledge
base's branch; compact header on one line with the right-hand panel open). Applications Knowledge-Base 1.2.4 and BI
Knowledge 1.9.4 (source manifests and the manifests inside the built `.oepapp` files checked). 1.0.63 was not
distributed, so the release notes `docs/releases/1.0.64.md` (`cdbc540`) cover upgrades from 1.0.60–1.0.63 and recap
1.0.63's content.

- [x] Gates 2026-12-14 on main `cdbc540` (fresh `OEP_DATA_DIR` per suite, `ELECTRON_RUN_AS_NODE` unset, Applications
  built first with `build:plugin:bi`, `build:plugin:kb-sources`, `build:plugin:legacy`): lint (1348 files), typecheck,
  scan 0 hits, full `npm test` 1490 pass / 0 fail / 3 skipped (1493; neither terminal timing flake occurred),
  `test:e2e:application-builders` 5/5, `test:e2e:bi-plugin` 15/15, `tests/e2e/connectors.ts` pass,
  `test:release:determinism` 1/1. `test:e2e:kb-sources` first run 6 pass / 1 fail ("Chromium downloads the conversion
  Skill template…": browser condition timed out waiting for the `synthetic-broken` option; nothing in that path changed
  since 1.0.63), then 7/7 and 7/7 when rerun alone.
- [x] Builds: `build:desktop -- 1.0.64` (public) and the company build with `--company-config` (company config
  present/valid; release payload scan passed; 128 executables and libraries on the allowlist).
- [x] Release tests on the ZIP: `test:install` 1/1, `test:plugins` 32/32 (`OEP_PREVIOUS_REF=aa80e76`), kb-marketplace
  contract 17/17 with `OEP_TEST_ELECTRON` set to `OEP.exe` extracted from the 1.0.64 ZIP. `test:upgrade` first run
  3 pass / 1 fail of 4 reported ("upgrade and rollback reconcile data and recover interrupted swaps": SQLite errcode 14
  "unable to open database file" on `web/telegram-chat.sqlite` during reconcile, so the upgrade rolled back as
  designed; no upgrade, maintenance or Telegram code changed since 1.0.63; treated as a Windows file-access timing
  failure), then 9/9 and 9/9 when rerun alone.
- Artifacts (SHA-256, size in bytes):
  - `OEP-1.0.64-windows-x64-desktop-setup.exe` 333d3d41f4e989fd600ecd48d7d0f3cb09d8ff0b9300858320a173645ae65ffd, 476645678
  - `OEP-1.0.64-windows-x64-desktop-company-setup.exe` 03da69b387041c5fd11d87e7806249dfe90a3f0f5fa552a02a0045c2508994e3,
    476645881 (internal distribution only)
  - `OEP-1.0.64-windows-x64-desktop.zip` 9d8e988f31454c8dc4195318a42f6a5e06d1dd767e6893969d95f46d5fc661ee, 930924589
  - `Knowledge-Base.oepapp` 1.2.4 569a227189493a50f3213e233ea124972acc90a2f9c06f39303ce357b3b857b1, 3561780
  - `BI-Knowledge.oepapp` 1.9.4 e5f7255e291de3d4d74c9ec260eb4eba6d77decf3ebeeb7e322f256dff869949, 3560525
- [ ] The company build still does not carry connector client values (Google OAuth client, OEP GitHub OAuth App): Gmail,
  Google Calendar and GitHub say an administrator must set them up. A build after the owner fills them in needs a new
  version number.
- [ ] Field checks on the company test PC with 1.0.64 (GUI only, synthetic knowledge bases):
  - [ ] upgrade 1.0.62 or 1.0.63 → 1.0.64: hashes match, sessions, ⚙ address and account kept;
  - [ ] import Knowledge-Base 1.2.4 and BI Knowledge 1.9.4;
  - [ ] 發布 from the workbench 審核 page pushes (「已推送至知識庫伺服器…」);
  - [ ] 重試推送 after a network or sign-in failure (not tested on 1.0.63 either);
  - [ ] 請 AI 幫我修 on a real document, including the knowledge base that answered 「AI 找不到…」 on 1.0.63;
  - [ ] Jira/Notion card after a cancelled sign-in shows only 連線; no 「等待你在 GitHub 授權…」 with GitHub not
    configured; card titles localized;
  - [ ] `git status` in the working copy is in sync after a push (no `ahead 1`);
  - [ ] 從服務上的分支 stays on the knowledge base's branch after 建立分支;
  - [ ] builder header stays one line with OEP's right-hand panel open;
  - [ ] real sign-in with each connector in the company environment (not done for 1.0.63).

## 2026-12-15 · Collapsed builder header = stage row (owner feedback 2026-12-15, branch `t3/compact-kb-builder-header`)

- [x] 建立知識庫 「收合」 hides the header line and the view tab row; the stage row stays with the connection dot and 展開
  at its end. Focus stays on the toggle; from 儀表板/卡片 the stage row stays and a chip returns to 建置; the chosen
  options are the toggle's title. Collapsed block at 1366×768: 169 → 60 px (92 px with the progress line); 900 px
  169 → 60 px; 390 px 387 → 275 px; expanded unchanged. DECISIONS "Collapsed builder header is the stage row alone".
- [x] Knowledge-Base 1.2.5, BI Knowledge 1.9.5. Not pushed, not merged.
- [x] Gates on the branch 2026-12-15 (fresh `OEP_DATA_DIR` per suite under %TEMP%, `ELECTRON_RUN_AS_NODE` unset): lint
  (1348 files), typecheck, scan 0 hits, `build:plugin:bi`, `build:plugin:kb-sources`, `build:plugin:legacy`, full
  `npm test` 1489 pass / 1 fail / 3 skipped (the known `project-terminal.test.ts` Windows timing flake; 14/14 rerun
  alone), `test:e2e:application-builders` 5/5, `test:e2e:kb-sources` 7/7 (its collapse test now checks the stage-row
  state), `test:e2e:bi-plugin` 15/15.
- [x] Round 1 of the Knowledge-Base Application test loop (owner process 2026-12-15: each round ships only `.oepapp`
  files for OEP 1.0.64; `oepCompatibility` is `>=1.0.60 <2.0.0`). Packages copied to
  `Documents/OEP-ops/kb-app-rounds/1.2.5/` outside the repo. The help page change reaches users with the next OEP build.
- [ ] Company test PC: import Knowledge-Base 1.2.5 and BI Knowledge 1.9.5; collapse on the laptop screen and with OEP's
  right-hand panel open; collapse from 儀表板 and return with a stage chip.

## 2026-12-15 · Round 2: 建置來源's Git block in the side panel (owner request 2026-12-15, branch `t3/compact-kb-builder-header`)

- [x] 「Git 儲存庫」 fieldset moved to a side-panel tab opened from 「Git 儲存庫…」 on a compact status line in 建置來源;
  Git results in the panel, failure marker on the line while the panel is closed. At 1366×768: 建置來源 560 → 165 px,
  stage-1 source block 1037 → 642 px, stage 1 1566 → 1172 px. DECISIONS "建置來源's Git block moves into the side panel".
- [x] Knowledge-Base 1.2.6, BI Knowledge 1.9.6. Not pushed, not merged.
- [x] Gates 2026-12-15 (fresh `OEP_DATA_DIR` per suite under %TEMP%): lint, typecheck, scan 0 hits, `build:plugin:bi`,
  `build:plugin:kb-sources`, `build:plugin:legacy`, `test:e2e:application-builders` 5/5, `test:e2e:kb-sources` 7/7,
  `test:e2e:bi-plugin` 15/15 (full `npm test` only before merge, per the owner's round process). Packages copied to
  `Documents/OEP-ops/kb-app-rounds/1.2.6/`.
- [ ] Company test PC (OEP 1.0.64): import 1.2.6 / 1.9.6; open and close the Git tab with the keyboard; commit, pull and
  push from the tab; a failing action (for example push while offline) with the tab closed shows the marker.

## 2026-12-15 · Round 3: branch follow, header beside the panel, AI repair of a widened value (owner feedback 2026-12-15, branch `t3/compact-kb-builder-header`)

- [x] A (Application): after 建立並切換 / 切換分支, 本機分支 and 在服務上建立分支's start branch follow the branch checked
  out (`915149c`); regression check in `kb-sources.test.ts`.
- [x] B (Application): header breakpoints are container queries on the command bar (`af842ec`). With the right-hand panel
  open: 1440×900 253 → 169 px, 1920×1080 169 px; other sizes unchanged. Asserted ≤ 180 px.
- [x] C (OEP core, adapter, `29764c0`): 「請 AI 幫我修」 accepts a fact value that adds Chinese words after its quote by cutting
  it back to the quoted part. Root cause and limits in DECISIONS "Round 3". Reaches users with OEP 1.0.65, not the
  `.oepapp` round.
- [x] D: card from a version line 「OEP 1.0.64」 is the model's judgement under the built-in "named entities" instruction;
  no change (DECISIONS "Round 3").
- [x] Knowledge-Base 1.2.7, BI Knowledge 1.9.7 (`3bd0ac9`); UI-only import check now 1.2.8. Not pushed, not merged.
- [x] Gates 2026-12-15 (fresh `OEP_DATA_DIR` per suite under %TEMP%): lint, typecheck, scan 0 hits, `build:plugin:bi`,
  `build:plugin:kb-sources`, `build:plugin:legacy`, `test:e2e:application-builders` 5/5, `test:e2e:kb-sources` 7/7,
  `test:e2e:bi-plugin` 15/15, `tests/contract/bi-repair-passages.test.ts` 9/9. Packages copied to
  `Documents/OEP-ops/kb-app-rounds/1.2.7/`. Full `npm test` still due before merge.
- [ ] Company test PC (OEP 1.0.64): import 1.2.7 / 1.9.7; switch and create a branch in the Git tab and check both
  selects; open ⚙ or the Git tab at 1440×900 and check the header stays one line above the stage row.
- [ ] OEP 1.0.65: retest C on the reported card.

## 2026-12-15 · Round 4: collapsed start hint, Git panel title once (reviewer request, branch `t3/compact-kb-builder-header`)

- [x] Collapsed header: start hint points at 展開 (`ce47c99`), en + zh-TW; checked in `application-builders-browser.test.ts`.
- [x] Git panel: title only on the tab; heading visually hidden but focusable, fieldset named by `aria-label` (`1f5bb0b`);
  checked in both the frame (`application-builders`) and the workbench (`kb-sources`).
- [x] Gates 2026-12-15: lint, typecheck, scan 0 hits, the three builds, `test:e2e:application-builders` 5/5,
  `test:e2e:kb-sources` 7/7 (after fixing the new check's locale), `test:e2e:bi-plugin` 15/15, repair contract 9/9.
- [x] Built on the owner's go (2026-12-15): Knowledge-Base 1.2.8, BI Knowledge 1.9.8 (`da73dcd`); UI-only import check
  now 1.2.9. Round gates passed again (lint, typecheck, scan 0, three builds, application-builders 5/5, kb-sources 7/7,
  bi-plugin 15/15, repair 9/9). Packages in `Documents/OEP-ops/kb-app-rounds/1.2.8/`. Not pushed, not merged.
- [ ] Company test PC (OEP 1.0.64): import 1.2.8 / 1.9.8; collapse the header and read the hint; open the Git tab and
  check the title shows only on the tab.

## 2026-12-15 · BI Knowledge frozen at 1.9.8 (owner decision)

- [x] DECISIONS "BI Knowledge frozen at 1.9.8". Import test no longer hard-codes Knowledge-Base versions (fix version =
  current patch + 1000); `test:e2e:application-builders` 5/5, lint and typecheck pass.
- [ ] Rounds from now: bump only `plugins/kb-sources/manifest.json` (next 1.2.9); leave BI at 1.9.8; keep BI behaviour
  and tests unchanged.
- [x] Research task: how releases ship the frozen BI 1.9.8 package — vendored bytes (see 2026-12-16 below).
- [ ] Whether BI knowledge bases can continue in Knowledge-Base, then decide removal.
- [ ] Round 5: waiting for the owner's field feedback.

## 2026-12-16 · GitHub OAuth App client ID (owner)

- [x] Owner registered OEP's GitHub OAuth App with Device Flow. The client ID is in `config/connectors.json` and `config/issue-report.json`, and GitHub's device-code endpoint accepted it.
- [x] Tests: connectors and issue-report contract 21/21, `tests/e2e/connectors.ts` passes, `test:e2e:issue-report` 17/17, lint and typecheck pass.
- [ ] Ships in OEP 1.0.65. On the company test PC, connect GitHub from Capabilities → Connectors with the device code, then send a test issue report and delete it from GitHub afterwards.
- [-] Google (Gmail, Calendar): deferred by the owner on 2026-12-16. The cards keep showing Not set up until a company Google Cloud OAuth client is provided.

## 2026-12-16 · GitHub Copilot as an external helper (owner request, branch `t3/copilot-provider`, target 1.0.65)

- [x] Copilot (`copilot_cli`, label 「Copilot」) is the sixth helper. It includes: pinned `@github/copilot@1.0.119` npm install; sign-in with GitHub through the browser, a device code or a fine-grained token; status, recheck, sign-out (a new OEP Copilot profile) and enable/disable (default off); helper turns, the assistant model source and the project orchestrator choice; and Web migration 051. Design: `docs/design/PROPOSAL_COPILOT_HELPER.md`. Decision: `docs/DECISIONS.md` 2026-12-16.
- [x] Clear "no Copilot entitlement" message (`external-cli-copilot-access`) in en and zh-TW. GitHub fine-grained tokens are masked like classic tokens.
- [x] Help: `docs/help/usage/settings-providers.md` has a Copilot section in both languages.
- [x] Kept unavailable, with the reasons given in the design note §5: web fetch and search; edits on project and allowed-folder turns (these turns are read-only); opening allowed single files; plugins and subagents; BI conversion; session resume.
- [x] Review fixes (Gemini review of `fd75167`..`86e9b3b`; decision: `docs/DECISIONS.md` "Copilot helper review fixes"):
  - the typecheck error in `tests/e2e/helper-install.test.ts` is fixed. The earlier note here said typecheck passed; it did not;
  - Copilot project and allowed-folder turns are refused (`external-copilot-project-config`) when the folder has `.github/skills`, `.github/agents`, `.agents`, `.claude/skills`, `.claude/agents`, `.claude/commands` or `.copilot`. `--add-dir` would load them as trusted configuration;
  - the copy filters now drop `.agents`, `.github/extensions` and `.github/mcp.json` for Copilot, and `.mcp.json` for every helper;
  - the read denies match Claude Code's blocked list plus `.copilot` and `.github/mcp.json`; `.copilot` is a blocked external-source name; the confidential-project hint names Copilot.
- [x] Re-check follow-ups: OEP's Copilot home sets `ignoredSkillsLocations` to every drive root, so Copilot no longer reads Skills from the parent folders of the working copy (the user's own folders). The Copilot sign-in help in en and zh-TW says the sign-in is shared with terminal Copilot and that OEP's Sign out does not delete it.
- [x] Tests (after the review fixes, fresh `OEP_DATA_DIR` under `%TEMP%`, `ELECTRON_RUN_AS_NODE` unset):
  - lint, typecheck and `npm run scan` (0 hits) pass;
  - `npm test`: 1510 tests, 1506 pass, 0 fail, 4 skipped;
  - `test:e2e:external-helpers`: 45/45 and 11/11. The owner-cap timing test (`external-helpers.test.ts` ~line 863) passed. It uses only Codex, and the Copilot changes do not touch it;
  - `tests/contract/copilot-helper.test.ts` and `tests/e2e/copilot-helper.test.ts`: 14/14.
- [ ] `composer-assistant-settings` and `assistant-project-browser` could not run in this worktree: `.phase0/assets/unpacked/opencode.exe` is missing. Their Copilot list changes are untested; run them on a machine with the Phase 0 assets.
- [ ] Live check with a real GitHub account that has Copilot (design note §6), on the company test PC with 1.0.65:
  - sign in with the browser and with a device code;
  - check that the account name is shown;
  - run a plain turn and a project turn;
  - sign out, then recheck;
  - with an account that has no Copilot, check the entitlement message.

## 2026-12-16 · Round 5: existing server knowledge base first, 1.2.8 field findings (branch `t3/compact-kb-builder-header`)

- [x] Stage 1: 「使用伺服器上已有的知識庫」 / 「在伺服器上建立新的知識庫」 radios, existing by default when the server lists
  any; 知識庫名稱 prefilled, 「開啟此知識庫」; already-opened repository offered and switched to (`79c0410`, `89133e4`).
- [x] 1.2.8 findings A–E (`89133e4`): collapsed header without guidance; no duplicate copy, equal names told apart;
  service start branch on a local-only branch; 新分支名稱 cleared; neutral loading state after 建立此知識庫.
- [x] Unused translation keys fixed (`20fb423`).
- [x] Knowledge-Base 1.2.10 (`479aacf`); BI Knowledge unchanged at 1.9.8. Not pushed, not merged.
- [x] Gates 2026-12-16 (fresh `OEP_DATA_DIR` per suite): lint, typecheck, scan 0 hits, the three builds,
  `test:e2e:application-builders` 5/5, `test:e2e:kb-sources` 7/7, `test:e2e:bi-plugin` 15/15 (after `1e5bd0d` kept the BI
  list labels unchanged), repair 9/9, `web-i18n` 1/1. Full `npm test`: 1489 pass, 2 fail, 3 skipped on the final commit;
  the two (`chat-workflow-preview`, `external-helpers`) pass alone (1/1, 10/10), and the full run one commit earlier
  had 1491 pass, 0 fail. Package in `Documents/OEP-ops/kb-app-rounds/1.2.10/`.
- [ ] Company test PC (OEP 1.0.64): import 1.2.10; connect to the service and check the default, the prefilled name and
  「開啟此知識庫」 on a repository already opened (switches, no second entry); collapse the header (stage row only);
  create a local-only branch and open 在服務上建立分支; create a knowledge base and watch the 建置來源 line.

## 2026-12-16 · Round 6: 1.2.10 field findings (branch `t3/compact-kb-builder-header`)

- [x] A: 建置來源 shows only 「正在建立知識庫…」 while a knowledge base is created.
- [x] B: an existing repository starts at the server's default branch.
- [x] C: several local copies are named with their short code and one is chosen to switch to.
- [x] D: the 「已在本機開啟為…」 notice clears as soon as another knowledge base is selected.
- [x] E: 「Git 操作失敗」 hidden text on 發布; root cause in `docs/DECISIONS.md` (marker text kept while hidden).
- [x] Knowledge-Base 1.2.11; BI Knowledge unchanged at 1.9.8. Not pushed, not merged.
- [x] Gates 2026-12-16 on `4e597b7` (fresh `OEP_DATA_DIR` per suite): lint, typecheck, scan 0 hits, the three builds,
  `test:e2e:application-builders` 5/5, `test:e2e:kb-sources` 7/7, `test:e2e:bi-plugin` 15/15, repair 9/9, `web-i18n`
  1/1, full `npm test` 1491 pass, 0 fail, 3 skipped. Package in `Documents/OEP-ops/kb-app-rounds/1.2.11/`
  (3,583,986 bytes, SHA-256 `120af659704c013aafb4d05ff9461dc31c192a8f27ffbee6792082c317a05e02`).
- [ ] Company test PC (OEP 1.0.64): import 1.2.11 and repeat the five checks.

## 2026-12-16 · Round 7: 1.2.11 field findings (branch `t3/compact-kb-builder-header`)

- [x] 1: lapsing page grant fixed in OEP core for 1.0.65 (`9a3bf93`); permission message says to reopen the page on 1.0.64.
- [x] 2: neutral 知識庫 list and build lines while a knowledge base is created.
- [x] 3: one-line stage row at a 1044 px builder with the side panel open.
- [x] 4: notice never drawn disabled; hidden 建置來源 keeps no previous text.
- [x] 5: AI repair for an unsupported text value uses its quote without the model (OEP core for 1.0.65, `aa53c98`).
- [ ] 5: Markdown table extraction: owner decision needed (vendored BI prompt, frozen at 1.9.8).
- [x] Knowledge-Base 1.2.12; BI Knowledge unchanged at 1.9.8. Not pushed, not merged.
- [x] Gates 2026-12-16 (fresh `OEP_DATA_DIR` per suite): lint, typecheck, scan 0 hits, the three builds,
  `test:e2e:application-builders` 5/5, `test:e2e:kb-sources` 7/7, `test:e2e:application-ui` 1/1, `test:e2e:bi-plugin`
  15/15, repair 10/10, `web-i18n` 1/1 (after `3bf6ace`), full `npm test` 1492 pass, 0 fail, 3 skipped on `3bf6ace`.
  Package in `Documents/OEP-ops/kb-app-rounds/1.2.12/` (3,586,098 bytes, SHA-256
  `ea77b5ba493c0141d990f2b4ed07a8121115c826c98e11e44d8e4ff6f8abfd79`).
- [ ] Company test PC: import 1.2.12 (on 1.0.64 the grant still lapses after 30 minutes; the message says to reopen).

## 2026-12-16 · Review of round 7 (branch `t3/compact-kb-builder-header`)

- [x] 1: AI repair takes a quote as the value only when it plausibly is the value (OEP core for 1.0.65, `fa73c76`).
- [x] 2: 開啟此知識庫 waits for the selected knowledge base's binding; one status read per knowledge base at a time.
- [ ] 3: stage chip rules scoped to Knowledge-Base: not changed (already in BI 1.9.8); owner/orchestrator to confirm.
- [x] 4: 建置來源 status retry cancelled on switch; error stays visible after the last retry.
- [x] 5: focus kept on 展開 or the 知識庫 list after 切換到該知識庫.
- [ ] Decide on Knowledge-Base 1.2.13 after the 1.2.12 field test (no bump in this round). Not pushed, not merged.

## 2026-12-16 · Knowledge-Base 1.2.13: Markdown table rows and re-check fixes (branch `t3/compact-kb-builder-header`)

- [x] Owner: the OEP core commits `29764c0`, `9a3bf93`, `aa53c98`, `3bf6ace`, `fa73c76` go into OEP 1.0.65.
- [x] Owner option A: one card per Markdown table row, in Knowledge-Base's own worker only (works on OEP 1.0.64).
- [x] BI Knowledge unchanged at 1.9.8 (digest test, `test:e2e:bi-plugin`).
- [x] Re-check 1: a busy status read is read again, not cached as unbound.
- [x] Re-check 2: focus returns to the 知識庫 list after 切換到該知識庫 with the header open.
- [x] Re-check 3: the 700 px stage 1 bound depended on fonts; replaced by line-height checks in 1.2.14.
- [x] Gates 2026-12-16 on `2c58ef8` (fresh `OEP_DATA_DIR` per suite): lint, typecheck, scan 0 hits, the three builds,
  `test:e2e:application-builders` 5/5, `test:e2e:kb-sources` 7/7, `test:e2e:application-ui` 1/1, `test:e2e:bi-plugin`
  15/15, repair 11/11, table rows 5/5, `web-i18n` 1/1, full `npm test` 1498 pass, 0 fail, 3 skipped. Package in
  `Documents/OEP-ops/kb-app-rounds/1.2.13/` (3,592,316 bytes, SHA-256
  `e2bccf2d99778ec91d27e7bf76b3ee52a5cd402f1581a6e3978f33ee17453a1e`).
- [x] 1.2.13 packed but superseded by 1.2.14 before distribution. Not pushed, not merged.

## 2026-12-16 · Knowledge-Base 1.2.14: table parsing review (branch `t3/compact-kb-builder-header`)

- [x] Fences carried across segments and closed per CommonMark; code spans and escapes in cells; table ends; setext
  separators; prompt wording. Tests in `tests/contract/kb-table-rows.test.ts`.
- [x] The 700 px source block bound replaced by line-height checks (re-check 3 of 1.2.13 closed).
- [ ] Known: a value quoted from a row's header line is accepted by the host (needs OEP core to reject).
- [x] Knowledge-Base 1.2.14 (1.2.13 packed, not distributed, number not reused). Not pushed, not merged.
- [x] 1.2.12 field test: 建置進度 neutral while creating; hidden reading line cleared; service branch list reloaded
  after a branch change; spec-sheet Markdown test.
- [ ] 1.2.12 field test: 「應用程式」 rail entry after 從檔案更新 not reproduced; OEP core if real (1.0.65); field data
  needed (see `docs/DECISIONS.md`).
- [x] Gates 2026-12-16 on `e8b52c1` (fresh `OEP_DATA_DIR` per suite): lint, typecheck, scan 0 hits, the three builds,
  `test:e2e:application-builders` 5/5, `test:e2e:kb-sources` 5/7 then the failed test alone 3/3 (the en case timed out
  on the reopened page's stage jump at line 1270, a timing race the test already notes), `test:e2e:application-ui` 1/1,
  `test:e2e:bi-plugin` 15/15, repair 11/11, table rows 11/11, `web-i18n` 1/1, full `npm test` 1504 pass, 0 fail,
  3 skipped. Package in `Documents/OEP-ops/kb-app-rounds/1.2.14/` (3,595,975 bytes, SHA-256
  `381cccfa8b5fc5b71cb52c70cd2111ab5904367b002f6ee47d3e94bd51dfec30`).
- [ ] Company test PC: import 1.2.14.

## 2026-12-16 · Knowledge-Base 1.2.15: approval step, workbench tabs, automatic folder runs (branch `t3/compact-kb-builder-header`)

- [x] Approval named as the last review step when every card is decided (「開啟審核並核准」, 「待核准」); test in
  `application-builders-browser.test.ts` (decide, approve in the workbench review, 發布 enabled, stage row moves on).
- [x] Side-panel tabs styled like the workbench's, with tab roles, arrows and Delete; visual and keyboard assertions.
- [x] 自動執行 on a folder continues to 審核 past failed files; empty and all-failed selections stop with a message.
- [x] Code review of 1.2.14: headings kept, CRLF/BOM normalized, indented code and list fences; branch list reloaded
  when the service picker is shown again.
- [ ] Owner discussion: merge 審核 and 發布 into one stage (not implemented).
- [ ] Telegram intake for Knowledge-Base: merge `t3/bi-freeze-kb-inbox` (conflicts with this branch) and ship OEP 1.0.65.
- [x] Gates 2026-12-16 on `4fbba80` (fresh `OEP_DATA_DIR` per suite): lint, typecheck, scan 0 hits, the three builds,
  `test:e2e:application-builders` 6/6, `test:e2e:kb-sources` 7/7, `test:e2e:application-ui` 1/1, `test:e2e:bi-plugin`
  15/15, repair 11/11, table rows 14/14, `web-i18n` 1/1, full `npm test` 1507 pass, 0 fail, 3 skipped. Package in
  `Documents/OEP-ops/kb-app-rounds/1.2.15/` (3,607,452 bytes, SHA-256
  `52e7edea8ece99a5a4d41d53e185b630082f30b201157a2987ad8c9d519a45d8`; KB 1.2.15, worker 1.7.2). Not pushed, not merged.
- [ ] Company test PC: import 1.2.15.

## 2026-12-16 · Knowledge-Base 1.2.16: external helpers in 擷取方法 (branch `t3/compact-kb-builder-header`)

- [x] 擷取方法 lists the external helpers; destination notes beside the choice and on the ingest stage; helper
  problems reported with the Settings fix when the run starts; benchmark and 「請 AI 幫我修」 stay on the Gateway.
  Test with the in-memory helper CLI in `application-builders-browser.test.ts`.
- [x] Gemini review of 1.2.15 (five findings) folded in, each with a failing-first test: auto-run submit guard and
  failed-files notice, preferred service repository after a branch reload, frame-tab focus, extract.py list and
  stray-fence context (worker 1.7.3), locale-aware failed-files list and singular.
- [ ] Plan for OEP 1.0.65 (core, separate commits; after 1.2.16 is reviewed unless the 1.0.65 merge window comes
  first):
  1. Helper readiness (installed, enabled, signed in) in `bi.catalog` / `bi.convertoptions` agents, so 擷取方法 lists
     only ready helpers and names the fix for the others.
  2. The benchmark and 「請 AI 幫我修」 on the chosen helper (new helper operations next to `bi-extraction` in
     `external-delegations.ts`), with the same quote checks; the page notes updated.
  3. Copilot as a helper once `t3/copilot-provider` is merged.
- [x] Gates 2026-12-16 on `0dd3048` (fresh `OEP_DATA_DIR` per suite): lint, typecheck, scan 0 hits, the three builds,
  `test:e2e:application-builders` 7/7, `test:e2e:kb-sources` 7/7, `test:e2e:application-ui` 1/1, `test:e2e:bi-plugin`
  15/15, repair 11/11, table rows 15/15, `web-i18n` 1/1, full `npm test` 1508 pass, 0 fail, 3 skipped. Package in
  `Documents/OEP-ops/kb-app-rounds/1.2.16/` (3,614,083 bytes, SHA-256
  `43be4083f8ed406db3c544f60e35cf411f57175812209fb5c7880d20a18fb3d0`; KB 1.2.16, worker 1.7.3). Not pushed, not merged.
- [ ] Company test PC: import 1.2.16.

## 2026-12-16 · BI frozen bytes, BI hidden from new installs, knowledge inbox in Knowledge-Base 1.2.9

Branch `t3/bi-freeze-kb-inbox` (from `t3/compact-kb-builder-header`). DECISIONS 2026-12-16.

- [x] Vendor BI Knowledge 1.9.8 (`plugins/frozen/`), `packBiPlugin()` returns it; frozen package scan test; release
  scan by recorded pdf.js digests; kb-sources payload test replaced by the frozen digest check.
- [x] Legacy label (舊版/Legacy) for BI in the Applications list and navigation; Quick Start and colleague guide install
  Knowledge-Base.
- [x] Inbox routing by target owner (OEP core, needs OEP 1.0.65): package rule, intake decision, runtime owner and
  status, schedule ownership, Telegram/Jobs wording.
- [x] Knowledge-Base 1.2.9: declares the inbox intake; builder shows the inbox schedule and who holds it.
- [x] Tests: `tests/contract/knowledge-inbox.test.ts` (package rule, shared intake, status, delegation to
  Knowledge-Base), `tests/e2e/kb-inbox.test.ts` (`npm run test:e2e:kb-inbox`: Telegram text + PDF through a
  Knowledge-Base schedule without BI; precedence with both; takeover after disabling the owner).
- [x] Help: knowledge-build, telegram-intake, schedules-jobs, applications (en + zh-TW).
- [x] Gates: lint, typecheck, scan 0 hits; npm test 1499 (1495 pass, 3 skipped, 1 fail: the kbSources.clean/dirty/
  merging/ready/ready-collapsed unused-key check, already failing on `t3/compact-kb-builder-header`); e2e kb-inbox 1/1,
  application-builders 5/5, kb-sources 7/7, bi-plugin 15/15, delegation 4/4, scheduled-tasks 1/1; test:telegram 9/9;
  test:plugins 32/32; test:desktop 73/73; release determinism 1/1; build:plugin:bi (frozen digest), kb-sources, legacy.
- [x] Review fixes (DECISIONS 2026-12-16 follow-up): per-target Telegram replies and paused counts with the
  Application named when both are installed; `plugin-inbox-owned` refusal shown by the frozen BI page; e2e for BI-owned
  targets (disabled, removed) and an untargeted link through the real Knowledge-Base pipeline; worker isolation
  precheck; OCR guide and SDK rule text. Gates: lint, typecheck, scan 0 hits; npm test 1500 (1496 pass, 3 skipped,
  1 fail: the same base-branch kbSources unused-key check); test:telegram 9/9, kb-inbox 2/2, knowledge-inbox contract
  5/5, application-builders 6/6, kb-sources 7/7, delegation 4/4, scheduled-tasks 1/1, bi-plugin Telegram cases 2/2.
- [ ] Owner review; not pushed, not merged. Merge after `t3/compact-kb-builder-header`.
- [ ] Test fragility (not from this branch): `npm run build:help` writes `.phase0/help/v1.json`; with it present, the
  test:telegram case "paired channel settings verify a third bot..." fails because the help matcher adds a
  Settings → Input hint to the helper prompt. Delete the generated file before test:telegram, or make the test pin no help.
- [ ] Company test PC with OEP 1.0.65: Telegram intake into a Knowledge-Base knowledge base with BI uninstalled.

## 2026-12-17 · Knowledge-Base 1.2.17: Gemini review of 1.2.16 (branch `t3/compact-kb-builder-header`)

- [x] 1.2.16 packed and reviewed, not distributed (number not reused). Not pushed, not merged.
- [x] Five findings fixed, each with a test that fails without it: unavailable helper kept and refused on save; helper
  fix says convert again; destination notice on 輸入與轉檔; key/token and size guidance; extract.py indented heading
  or fence ends a list item (worker 1.7.4).
- [x] Gates 2026-12-17 on `10308ad` (fresh `OEP_DATA_DIR` per suite): lint, typecheck, scan 0 hits, the three builds,
  `test:e2e:application-builders` 7/7, `test:e2e:kb-sources` 7/7, `test:e2e:application-ui` 1/1, `test:e2e:bi-plugin`
  15/15, repair 11/11, table rows 16/16, `web-i18n` 1/1, full `npm test` 1509 pass, 0 fail, 3 skipped. Package in
  `Documents/OEP-ops/kb-app-rounds/1.2.17/` (3,617,934 bytes, SHA-256
  `216d114c857029e424d3e48cb00a52a92e49488248cd1398b13b3f8392430728`; KB 1.2.17, worker 1.7.4). Not pushed, not merged.
- [x] Gemini re-check of 1.2.17: pass. 1.2.17 uploaded to the kb-app-test prerelease by the orchestrator; field test
  on the company test PC running. No version bump until it reports.
- [x] Next round backlog, done in 1.2.19 (see below). Was (Gemini, both Low and pre-existing):
  1. extract.py: a `---` thematic break (or setext underline) without a blank line does not close an open list item;
     check for a thematic break (0–3 columns, three or more of `-`, `*` or `_` with optional spaces or tabs, no `|`)
     next to the heading and fence check.
  2. bi-builder.js: on a knowledge-base switch `settings` is cleared without `drawStageDestination()`, so a failed
     `loadSettings()` leaves the previous knowledge base's helper notice; redraw it there. Consider a compact notice
     or tooltip on 自動執行, which is visible from stages 3–5 while the helper notice is on stages 1–2.
- [ ] OEP 1.0.65 core plan (see the 1.2.16 section) unchanged.

## 2026-12-17 · 1.0.65 integration (branch `t3/release-1.0.65`, from local `main` `da61d13`)

- [x] Merged in order, no fast-forward: `t3/installer-missing-version` (`04d6178`), `t3/weekly-member-chart` (`a25857e`),
  `t3/copilot-provider` (`c9130b7`), `t3/terminal-npm` (`46448ec`), `t3/compact-kb-builder-header` at `22f8748`
  (`7ff48a2`, Knowledge-Base 1.2.17), `t3/bi-freeze-kb-inbox` (`465db04`).
- [x] Conflicts: DECISIONS and TASKS kept every entry from both sides, in date order. The BI/KB merge kept the longer
  `plugin-runtime-forbidden` text from the KB branch and added `plugin-inbox-owned` (en, zh-TW, server messages); the
  Knowledge-Base manifest keeps 1.2.17 with worker 1.7.4 and the inbox intake; the kb-sources contract test uses the
  frozen-BI check (the old byte-identical worker loop no longer applies); the BI builder browser test keeps both checks.
- [x] Integration fix: a test machine name in the 1.2.14 decision replaced with generic wording (`862e8b5`).
- [x] Gates (fresh `OEP_DATA_DIR`, `ELECTRON_RUN_AS_NODE` unset): lint, typecheck, scan 0 hits; `npm test` 1587
  (1582 pass, 5 skipped); `test:desktop` 78 (76 pass, 2 skipped); external-helpers 56/56; helper-install 9/9;
  company-workflows 8/8; application-ui 1/1; application-builders 8/8; kb-sources 7/7; kb-inbox 2/2; bi-plugin 15/15;
  bi-extraction 7/7; main-terminal 1/1; terminal-copy 6/6; assistant-project-browser 1/1; `test:plugins` 32/32;
  plugin builds kb-sources 9/9, bi 9/9, legacy 18/18; `test:install` 2/2 and `test:upgrade` 9/9 against a local
  test-only `dist/OEP-1.0.65-windows-x64-desktop.zip` (no company config, not distributed).
- [x] Owner/coordinator: the integrated Knowledge-Base package is versioned 1.2.18 (see the release section below).
- [x] Release build and release notes done (section below). Not pushed; the 1.0.65 field checks are open there.

## 2026-12-17 · Release 1.0.65 (branch `t3/release-1.0.65`)

Content since 1.0.64 (`git log da61d13..b07ee69`, plus the commits below): installer reinstalls a missing or broken
version folder and warns when run elevated; setup's Gateway page waits for Install; SDE weekly mail per-member split
chart; GitHub Copilot CLI as an external helper (shared Windows credential store, documented); OEP's GitHub OAuth App
client ID (GitHub connector and issue report); agent terminal subfolders, 300 s with resume, partial output on timeout,
approval card for cmd lines past the scope and for PowerShell/other shells (Outlook helper exception), hardening (no
programs from the current folder, `/d /v:off`, PATH absolute folders only); Application page grant renewal and the AI
repair core commits (`29764c0`, `9a3bf93`, `aa53c98`, `3bf6ace`, `fa73c76`); BI Knowledge frozen at 1.9.8 (legacy) and
the knowledge inbox in Knowledge-Base; Knowledge-Base 1.2.18 bundled.

- [x] Knowledge-Base 1.2.18 (`19312aa`): 1.2.17 was already distributed for field testing without the inbox, so the
  integrated package gets a new number. Worker stays 1.7.4: every worker Python file in the built 1.2.18 package is
  byte-identical to the distributed 1.2.17 package (only `manifest.json` and the page bundle `ui/main.js` differ).
  DECISIONS "Knowledge-Base 1.2.18 for OEP 1.0.65".
- [x] Release notes `docs/releases/1.0.65.md` (`f43f02e`), upgrades from 1.0.60–1.0.64; known issue: 問答 on the KB page
  of a newly published service-hosted knowledge base may answer 「知識庫找不到相關資料」 while the main assistant finds
  the cards (fix in a later Knowledge-Base update).
- [x] Gates 2026-12-17 on `f43f02e` (fresh `OEP_DATA_DIR` per suite under %TEMP%, `ELECTRON_RUN_AS_NODE` unset,
  Applications built first): `build:plugin:bi` 9/9 (frozen digest), `build:plugin:kb-sources` 9/9,
  `build:plugin:legacy` 18/18; lint (1368 files), typecheck, scan 0 hits; KB/BI contract tests (kb-sources,
  knowledge-inbox, kb-table-rows, bi-repair-passages, kb-marketplace) 60 pass / 1 skipped (the Electron case, run below);
  `test:e2e:application-builders` 8/8, `test:e2e:kb-sources` 7/7, `test:e2e:kb-inbox` 2/2, `test:e2e:bi-plugin` 15/15;
  full `npm test` 1587 (1584 pass, 0 fail, 3 skipped; none of the known flakes occurred).
- [x] Builds: the old test-only ZIP/setup in `dist/` removed first. `build:desktop -- 1.0.65` (public), then the company
  build with `--company-config` (one command builds the public and the company setup from one ZIP): company config
  present/valid; release payload scan passed (敏感資料掃描通過); 128 executables and libraries on the allowlist. Public
  setup and ZIP hashes identical in both runs.
- [x] Release tests on the ZIP (`OEP_TEST_RELEASE=dist/OEP-1.0.65-windows-x64-desktop.zip`): `test:install` 2/2,
  `test:upgrade` 9/9, `test:release:determinism` 1/1, kb-marketplace contract 17/17 with `OEP_TEST_ELECTRON` set to
  `OEP.exe` extracted from the 1.0.65 ZIP, `test:plugins` 32/32 with `OEP_PREVIOUS_REF=aa80e76` (as for 1.0.64).
  Notes:
  - `test:install`/`test:upgrade` without `OEP_TEST_RELEASE` look for `OEP-*-windows-x64.zip` /
    `OEP-0.0.0-windows-x64.zip` and fail with "Run npm run build:release first"; set it to the desktop ZIP.
  - A second run failed all install/upgrade cases with 「偵測到正在執行的 OEP 或 OpenCode」 while another session's
    `opencode.exe` ran; rerun after it ended (not killed).
  - With `OEP_PREVIOUS_REF=cdbc540` (the 1.0.64 build commit) `test:plugins` is 31/32: "installed BI Knowledge and
    Knowledge-Base survive the upgrade to Applications" needs a source from before Applications (it installs
    `.oepplugin` files with a synchronous packer; at `cdbc540` the packer is async and also reads `pdfjs-dist` from the
    old source's own folder). Use `aa80e76`. Test fragility, not a product failure.
- Artifacts (SHA-256, size in bytes):
  - `OEP-1.0.65-windows-x64-desktop-setup.exe` 35407f1a0fd6ee7ae35a156e289e14ada5a9c4079b5f8989ede4d432a9948dbe, 476762740
  - `OEP-1.0.65-windows-x64-desktop-company-setup.exe` 1c859bea85fc84a4f03c627a004d98634f236a5d50d36dda205d1e61d25a0b7f,
    476762934 (internal distribution only; copied to `Documents/OEP-ops/candidates/` outside the repo)
  - `OEP-1.0.65-windows-x64-desktop.zip` 2afb1658e4dc4d80117a51c014cd08c7eaa211fe3267a1eccf1d871750ed374e, 931359812
  - `Knowledge-Base.oepapp` 1.2.18 71d73b8d54c4c302d95b84e79655a0b3265019329e32d9f8a8f227c048dc8fe0, 3628767
  - `BI-Knowledge.oepapp` 1.9.8 ba3d28a739c129377bfdd9cd5a70a872f7f87a5d4f41900c8857610b4944fd8e, 3568219
  (the copies inside the ZIP have the same digests)
- [ ] Not pushed, not merged to `main`.
- [ ] Field checks on the company test PC with 1.0.65 (GUI only, synthetic data):
  - [ ] upgrade 1.0.64 → 1.0.65: hashes match, sessions, ⚙ address and account kept; Gateway page waits for Install;
  - [ ] installer: delete the version folder by hand, run the same setup again, OEP reinstalled with shortcuts;
  - [ ] elevated setup (Run as administrator) shows the warning, Cancel is the default;
  - [ ] Copilot: install and sign in with a real GitHub account that has Copilot; one helper turn;
  - [ ] agent terminal: `npm create vite` and `npm install` in a `web` subfolder (cold cache) past 75 s; deleting
    `node_modules` and a PowerShell line show the card; Allow once / Deny;
  - [ ] SDE weekly mail: a real draft shows the per-member chart with readable names;
  - [ ] Telegram intake into a Knowledge-Base knowledge base (with BI uninstalled);
  - [ ] Application page open over 30 minutes keeps working (permission renew);
  - [ ] import Knowledge-Base 1.2.18 (from 1.2.17) and check the inbox schedule on its page;
  - [ ] GitHub connector device-code sign-in and a test issue report (delete it afterwards);
  - [ ] known issue: 問答 on a newly published service-hosted knowledge base (expected to fail until the KB fix).
- [x] Find the cause of the intermittent update-ref failure (branch `t3/kb-server-update-ref-fix`, 2026-12-17, not
  pushed): the hidden ref lock path passed the 260-character Windows limit when `OEP_DATA_DIR` was long enough
  (`Filename too long`). The KB server now runs its history-ref Git commands with `core.longpaths=true`, and the
  contract test always uses a path over the limit. See DECISIONS 2026-12-17 「KB server: long paths for hidden history refs」.

## 2026-12-17 · Knowledge-Base 1.2.19: field test of 1.2.17 (branch `t3/compact-kb-builder-header`)

- [x] 1 問答 found nothing for a new knowledge base: table-row cards named with the document and headings (KB) and
  cards matched by name in every BI knowledge base (core `bd5b8cd`).
- [x] 2 damaged PDF reported as such (KB worker; core `d6b9ad0` keeps the issue), run log separated and with reasons,
  自動執行 names each failed file's short reason.
- [x] 3 stage times per stage, cleared on a new run, 自動執行 shows its whole time.
- [x] 4 自動執行 counts the held-back cards and points to 擷取入庫.
- [x] 5 stale notices: source-type switch, created notice after a run starts, 「已送審」 after every card is decided.
- [x] 6 help and page hint: 自動執行 goes on to 送審 and stops at 審核 (en and zh-TW).
- [x] 7 「開啟審核並核准」 opens at 核准 (core `2ad6e78`), one highlighted button.
- [x] 8 nameless helper shows its provider.
- [x] 9 stage names stay whole in the narrow header.
- [x] 10 本機資料夾 needs an empty folder: hint and clearer error (by design).
- [x] 11 report only: the main assistant's saved model source (same cause as 8), not a defect.
- [x] Backlog A (thematic break ends a list item) and B (notice redrawn on a switch, 自動執行 tooltip).
- [x] Renumbered from 1.2.18 to 1.2.19: 1.2.18 is the KB package bundled in OEP 1.0.65 (1.2.17 + Telegram inbox).
  Worker 1.7.5 (never shipped). Installs on OEP 1.0.64 and 1.0.65; the core commits go into 1.0.66.
- [x] Merge clean-up: the inbox merge (`200eedc`) had taken release-only texts and records (Copilot, agent terminal and
  others) from the 1.0.65 integration resolutions; `34f72be` keeps only what either merged side had. The Telegram inbox
  help paragraph moved to the Telegram intake topic (`c21e870`): knowledge-build went past the 32 KiB topic limit.
- [x] Gates on `c21e870` (fresh `OEP_DATA_DIR` under `%TEMP%`, `ELECTRON_RUN_AS_NODE` unset): lint, typecheck, scan and the
  legacy, KB and BI builds pass; `test:e2e:application-builders` 8/8, `test:e2e:kb-sources` 7/7,
  `test:e2e:application-ui` 1/1, `test:e2e:bi-plugin` 15/15, `test:e2e:kb-inbox` 2/2, bi-repair-passages 11/11,
  kb-table-rows 17/17, web-i18n 1/1, `npm test` 1521 tests: 1518 pass, 0 fail, 3 skipped. (The run before the clean-up
  failed on the i18n check and the help size; one kb-sources English case timed out once and passed in the rerun.)
- [x] Package: `Documents/OEP-ops/kb-app-rounds/1.2.19/Knowledge-Base.oepapp` (3,631,033 bytes, SHA-256
  `afb5c834f54467dad1cee41be083d9cc983db6e42962b876d54333c076568db8`; KB 1.2.19, worker 1.7.5,
  `0.0.0 || >=1.0.60 <2.0.0`). Not pushed, not merged.
- [-] Field test of 1.2.19: replaced by 1.2.20 (Gemini review of 1.2.19, below); 1.2.19 was packed, never uploaded.
- [-] Step 3: core full version of 擷取方法 (helper readiness, benchmark and 「請 AI 幫我修」 on the chosen helper,
  Copilot decision) for OEP 1.0.66. Superseded: Knowledge-Base is frozen at 1.2.20 and the step-3 commits are not
  merged (Knowledge pipeline Application, below).

## 2026-12-17 · Knowledge-Base 1.2.20: Gemini review of 1.2.19 (branch `t3/compact-kb-builder-header`)

- [x] Should fix: 自動執行 on one file or a URL goes on to 送審 and stops at 審核 (`c7aaea7`).
- [x] Nits: held-card count per domain, run time only on its run, 「已送審」 replaced once every card is decided
  (`c7aaea7`); approve focus in the opened review tab (core `22d7c14`, ships with 1.0.66); later H1 names its rows
  (`b21ab37`, worker 1.7.6); English stage row at 516–700 px (`4776537`).
- [x] Step 3 work-in-progress kept apart on local branch `t3/kb-helper-stages-wip` (`425bb6c`), not in this round.
- [x] Gates on `d28458b` (fresh `OEP_DATA_DIR` under `%TEMP%`, `ELECTRON_RUN_AS_NODE` unset): lint, typecheck, scan and the
  legacy, KB and BI builds pass; `test:e2e:application-builders` 8/8, `test:e2e:kb-sources` 7/7,
  `test:e2e:application-ui` 1/1, `test:e2e:bi-plugin` 15/15, `test:e2e:kb-inbox` 2/2, bi-repair-passages 11/11,
  kb-table-rows 18/18, web-i18n 1/1, `npm test` 1522 tests: 1517 pass, 2 fail, 3 skipped. The two failures were both in
  `tests/contract/local-api.test.ts` (a streamed reply timed out); that file alone passed 4/4 (Windows flake, not
  touched by this round).
- [x] Package: `Documents/OEP-ops/kb-app-rounds/1.2.20/Knowledge-Base.oepapp` (3,633,239 bytes, SHA-256
  `fd267202214d5c45175fef4b55c720098468c14eff38a32129b979776f285bd1`; KB 1.2.20, worker 1.7.6,
  `0.0.0 || >=1.0.60 <2.0.0`). Not pushed, not uploaded.
- [ ] Field test of 1.2.20 on OEP 1.0.64/1.0.65 (items 1, 2 and 7 of the 1.2.17 field test complete only with the
  core commits in 1.0.66).
- [-] Step 3 (ready-only helpers, `f875e1e`..`21875fc`): superseded by the Knowledge pipeline design below; not merged.

## 2026-12-17 · Knowledge fully independent of the OEP core (owner decision, target OEP 1.0.66, Knowledge-Base 1.3.0)

- [x] Design: `docs/design/KNOWLEDGE_APP_INDEPENDENCE.md` (branch `t3/kb-independence-design`, based on `21875fc`);
  revision 2 resolves the Gemini design review (5 blockers, 7 should-fix, nits).
- [ ] Owner answers to the twelve questions in §9 of the design (BI 1.9.8 option, Workflow cards, upgrade offer, review
  page, knowledge-server credentials, knowledge server program, tool names, core document reading, step-3 commits,
  App SDK knowledge methods, service sandbox profile, Knowledge toolbox switch).
- [ ] Migration steps S0–S13 (§8 of the design, revision 2: about 162.5 agent-hours, critical path about 95): S0 spike (Node service in
  the worker sandbox), S1 `packages/app-api`, S2 installation (services, agent tools, help, Skills), S3 host calls,
  S4 untangle non-Knowledge code, S5 move the backend, S6 move the UI and strings, S7 help/Skills/prompts, S8 main
  assistant tools, S9 data adoption and upgrade fixtures 1.0.61–1.0.65, S10 BI per the owner's answer, S11 remove from
  core with a boundary check, S12 test port, S13 release gates and review.
- [ ] Until the move lands: no new Knowledge-specific code in core; Knowledge-Base rounds on OEP 1.0.65 continue from
  `t3/compact-kb-builder-header`.

## 2026-12-17 · Knowledge pipeline Application (owner re-scope; target OEP 1.0.66, `oep.knowledge` 1.0.0)

- [x] The move-everything plan (section above) is superseded; its design is kept as background and as the removal
  checklist for the legacy code.
- [x] Design: `docs/design/KNOWLEDGE_PIPELINE_APP.md` (branch `t3/kb-independence-design`).
- [x] Owner answers Q1–Q4 (2026-12-17): Gateway caps lifted to the model's own limits via `models.generate`; no
  migration or export; knowledge service supported; tool names `oep_kb_*`. Design revision 2 after the Gemini review.
- [x] Owner answers Q5–Q8 (2026-12-17): knowledge service as read; Git required (not bundled); 更換 Skill redoes all
  cards in one commit; tools also for Claude Code and Codex. Design revision 3 (final) after the Gemini re-check.
- [x] Owner confirmations (2026-12-17): C1 as recommended; C2 changed, so scanned PDFs and images are in 1.0.0 through
  a generic core `documents.ocr` (new step S15, core B; estimate 65.5 → 71 agent-hours).
- [x] S0 spike (branch `t3/kb-pipeline-s0`): tool job about 1.4 s to the first RPC (p95 under 1.7 s), staging
  about 1,300 files per second, `kind: "repo"` root push works against an empty repository; 95 MB per-push limit
  noted for S6. Go (DECISIONS 2026-12-17, Knowledge pipeline S0 spike).
- [ ] Steps S1–S15 (§9 of the design, 71 agent-hours, critical path about 27): core A S1 `repo.*` → S2 picks, staging, preview, error codes → S3 `agentTools` and grants → S7 helper MCP
  bridge; core B S5 `models.generate` → S15 `documents.ocr` for every Application → S4 `helpers.run` → S6 service
  connection and KB server `kind: "repo"` → S8 release; app A S9 card check → S10 placement, undo, Skill redo → S11
  converter (with OCR) and runner → S12 index and tools; app B S13 page (done on `t3/kb-pipeline-app-page`, see below); then
  S14 end to end, labels and review.
- [x] App A S9–S12 (branch `t3/kb-pipeline-app-engine`): card check, header subset and Skill contract; placement,
  raw naming, undo, Skill redo with C1; converter with OCR and the runner; SQLite index, summary and the four
  `oep_kb_*` answers; the page's run chain and read jobs. 162 app tests pass (`npm run test:app:knowledge`);
  `npm run build:plugin:knowledge` gives `dist/plugins/Knowledge.oepapp`. Lint, typecheck and scan (0 hits) pass;
  full `npm test` 1,591: 1,583 pass, 5 skipped, 3 failed, of which two pass alone and one is the known `update-ref`
  KB server test. Against the fake core only: real core calls wait for core A/B (S14).
- [x] Core B S5, S15, S4, S6, S8 (branch `t3/kb-pipeline-core-services`, core A and app A merged in): `models.generate`,
  `documents.ocr` for every Application, `helpers.run`, the neutral knowledge-service connection with `repo.service`,
  `repo.serviceList`, `repo.clone`, `repo.remote` and KB server `kind: "repo"` (`GET /v1/kbs?kind=repo`), and the
  release bundling of `Knowledge.oepapp` with Knowledge-Base 1.2.21. Release determinism passes.
- [x] (S14: contract.json, the preview and the SDK test list them; external SDK patch prepared, not pushed) **Blocking `npm test` (3 SDK contract tests):** the runtime now dispatches `models.generate`, `helpers.*`,
  `files.pick` and `repo.*` (core A and core B), but the OEP-plugin SDK contract (`tests/fixtures/plugin-sdk/contract.json`
  `rpcMethods`, `hostRules.sha256`, contract/SDK version) and the SDK preview (`apps/app-sdk/src/preview.ts`
  `previewPageMethods`, `previewAllows`) do not list them. Needs a coordinated SDK contract bump (external SDK
  repository) before merge; decision for the orchestrator or owner.
- [x] (S14) Page adopts core's names (S14, DECISIONS core B error codes): drop the `plugin-` prefix in `errors.js`, refusal
  reasons `too-large` and `service-outdated`, `repo.service` status `{ connection }`, `connect` with `url`.
- [ ] Core B follow-ups (S14 done: `previewAllows` knows the new calls; manifest `dataScope: plugin-workspace`). Still open: a test that dashboard-read and tool jobs do not get `documents.ocr`; SDK preview
  (`previewAllows`) does not know `helpers.*` or the repo service calls; app A's manifest declares `dataScope: none`
  but `repo.*` needs `plugin-workspace` (S14); move `openlab-client.ts` out of `knowledge-sources/` before the legacy
  app is removed.
- [x] (S14: tools and `ui` are in `manifest.json`, job folders `input/`/`output/`, `{error}` results are job errors) S14: wire `payload/tools.json` into core A's agent-tool declaration; confirm the job-folder layout
  (`kbapp/jobdir.py`) and the contract questions in DECISIONS (app A S9–S12); page treats `{error}` results as job
  errors; move the `ui` block into `manifest.json` after the merge.
- [ ] Knowledge-Base 1.2.x and BI Knowledge 1.9.8 frozen as legacy: no new rounds (1.2.21 is only the rebuilt release bundle, worker 1.7.6); removal later
  with the owner's OK.
- [x] Core A S1–S3 and S7 (branch `t3/kb-pipeline-core-repo`, not merged; the orchestrator merges): generic `repo.*`,
  `files.pick`, job staging and output handles, repo-file preview, new error codes; `components.agentTools`,
  `agent_app_reads` grants (web schema 52), queued read-only tool jobs, Gateway broker tools and the Claude Code /
  Codex help bridge; SDK contract 1.4.0. Contracts: design §6.2.1 and §6.2.2; decisions: DECISIONS 2026-12-17,
  Knowledge pipeline core A.
- [ ] Field test (no real accounts in S14): check the app tools in a real signed-in Claude Code and Codex helper turn (the bridge's `permissions.allow`
  for Claude Code is covered by unit tests only).

## 2026-12-17 · Integration branch `t3/kb-pipeline` (from `main` `6d5cad5`)

- [x] Merged `t3/compact-kb-builder-header` at `65b81d2` (Knowledge-Base 1.2.20, worker 1.7.6); step-3 commits not
  merged. Cherry-picked the design commits `7e148d7`..`5735b48` only (decision: DECISIONS 2026-12-17, same title).
- [x] Gates (fresh `OEP_DATA_DIR` under `%TEMP%`): lint (1,369 files), typecheck and `npm run scan` (0 hits) pass;
  `build:plugin:bi` gives the frozen 1.9.8 bytes, `build:plugin:kb-sources` gives 1.2.20 / 1.7.6; `npm test` 1,591
  tests: 1,585 pass, 5 skipped, 1 fail. The failure is `tests/contract/kb-server.test.ts` "KB Git history retains and
  packs …" (`git update-ref --stdin` exits 128). It is intermittent: 15 of 17 reruns alone passed. `apps/kb-server` and
  the test are identical to main, so the merge did not cause it.
- [x] Decide the number of the bundled Knowledge-Base package: 1.2.21, worker 1.7.6 (worker files byte-identical;
  DECISIONS 2026-12-17, core B S5/S15/S4/S6/S8).
- [ ] Find the cause of the intermittent `update-ref` failure in the KB server history test.
- [ ] S6: owner decision on knowledge bases whose push exceeds the service's 95 MB per-request limit (S0 finding).

## 2026-12-17 · Knowledge pipeline S13: the page (app B, branch `t3/kb-pipeline-app-page`)

- [x] Two screens and the card panel in `plugins/knowledge/payload/ui/` (design §1): list, new knowledge base with the
  Skill check, ① raw data with Gateway / Claude Code / Codex, ② ready cards, last result with reasons, 撤銷上一次 with
  the reason when disabled, the C1 removed-card list after 更換 Skill, card filters, the read-only card panel, ⋯ menu
  (更換 Skill, 重建索引, 開啟資料夾, push / pull / put on the service, delete), Git-missing message, help in the page.
- [x] Messages: Git missing; scans and 「請先把圖片轉成 PNG 或 JPEG」, 「這個檔案沒有可讀的文字」 with the OCR warning;
  knowledge-service refusals (size with the limit, behind, secret, outdated server, signed out, unreachable);
  helpers not ready (probe-failed, probe-timeout, …) with 重新檢查; helper failures during a run; manual edits.
- [x] Contract notes and questions: `docs/design/KNOWLEDGE_PIPELINE_PAGE.md`.
- [x] Tests: `npm run test:e2e:knowledge-page` (4 contract + 12 browser tests, fake core); the contract file also runs
  in `npm test`.
- [x] S14: run the page against app A's worker and the real core calls; settle the contract questions (page note §5).
- [x] (S14) S8/S14: the Application manifest (`components.pages[].ui`, `ui/` files in `manifest.files`) is app A's and the
  release step's; the page assumes entry `ui/index.html` and worker `oep.knowledge.worker`.

## 2026-12-17 · Knowledge pipeline S14: integration and end to end (branch `t3/kb-pipeline`, not pushed)

- [x] Merged core A, core B (with app A) and app B; contract aligned end to end (DECISIONS 2026-12-17, S14).
- [x] SDK contract 1.4.0 in `contract.json`, the SDK preview and the SDK test; external SDK repository change prepared
  as two local patches (not pushed): `docs/host-contract-1.4.0.md` in that repository lists what remains there.
- [x] `npm run test:e2e:knowledge-pipeline` (4 tests, real core, real worker, page code and the real page in
  Chromium): create with a Skill; path ① on a Gateway stand-in with a context split and a scanned PDF page through
  `documents.ocr`; path ② with hash matching, `tag-required` and `raw-missing`; undo; Skill change with C1; index
  and summary; the four `oep_kb_*` tools after the Agents-page grant, and again after a restart; Git missing in the
  real page; knowledge service connect, create, clone, push, fast-forward pull and the 413 refusal on the Gitea test
  server; Knowledge 1.0.0 beside Knowledge-Base 1.2.21 and BI Knowledge 1.9.8. Needs `OEP_PYTHON` with pypdfium2.
- [x] Six real mismatches found by it and fixed (DECISIONS S14 lists them), each with a unit or contract test.
- [x] Legacy 「舊版」 label for Knowledge-Base 1.2.x beside BI 1.9.8 in Applications.
- [x] Gates, each with a fresh `OEP_DATA_DIR` under `%TEMP%`: scan 0 hits; lint (1,463 files); typecheck; plugin builds
  knowledge, bi (9/9), kb-sources (9/9), legacy (9/9 twice); `test:app:knowledge` (166 Python tests); `test:knowledge`
  61/61; `test:plugins` 33/33; `test:knowledge-service` 3/3; `test:e2e:knowledge-page` 16/16;
  `test:e2e:knowledge-pipeline` 4/4; `test:e2e:kb-sources` 7/7; `test:e2e:bi-plugin` 15/15; `test:e2e:kb-inbox` 2/2;
  `test:e2e:application-builders` 8/8; `npm test` 1,625: 1,620 pass, 5 skipped, 0 fail; `test:release:determinism`
  1/1; `build:release` (release scan passed), `test:install` 2/2 and `test:upgrade` 9/9 with `OEP_TEST_RELEASE` set
  to the local zip. bi-plugin and kb-inbox first failed on a missing git-ignored `.phase0/source`; they pass with it
  copied from another worktree (not committed).
- [ ] Field test: Claude Code and Codex helper runs and the app tools in a real signed-in helper turn (unit coverage only).
- [ ] Field test: Git with a very long OEP data folder path (`'$GIT_DIR' too big` seen with a 110-character test path).
- [ ] Owner: review, then merge `t3/kb-pipeline` into main and apply the external SDK patches.

## 2026-12-17 · Upgrade stop and installed-check speed (branch `t3/upgrade-stop-fix`, from `main` `6d5cad5`, next OEP release)

Field report from the 1.0.64 → 1.0.65 upgrade on the company test PC. DECISIONS "Upgrade stop and installed-check
speed: field fixes after 1.0.64 → 1.0.65".
- [x] Launcher: closes the workspace threads' Python file workers on every stop. If anything else is still open, it
  logs the resource kinds and exits after 2 s.
- [x] Upgrader: after the 30 s wait it ends a launcher that recorded a clean stop and listens on nothing. It ends only
  that process and its descendants, after an identity check; it never ends the gateway or the shell. In every other
  case today's failure stays.
- [x] Installed-check: one compiled tree walk with attribute-only link checks. On this PC, under Windows PowerShell
  5.1, it went from 3.4–6.2 s to 1.1–1.3 s for the real 8,245-file tree.
- [x] Tests: `upgrade-launcher-stop` (8, 5.1 and pwsh), `workspace-workers-close` (1), `maintenance-tree` (2, 5.1 and
  pwsh).
- [x] Gates (fresh `OEP_DATA_DIR` per suite):
  - lint (1372 files), typecheck, scan 0 hits;
  - full `npm test` 1598 (1593 pass, 0 fail, 5 skipped);
  - `test:desktop` 78 (76 pass, 2 skipped);
  - `test:install` 2/2 and `test:upgrade` 9/9 against a local `npm run build:release` ZIP (`OEP-0.0.0`, test-only).
- [ ] Root cause of the lingering field launcher not reproduced here (idle file workers alone did not keep it alive).
  Next field upgrade: read `maintenance.log` (`ENDED LINGERING OEP LAUNCHER …`) and the service log
  (`OEP service still had open resources after stopping: …`) to name the open handle.
- [ ] Re-measure the installed-check on the company test PC (183 s before) with the next release's setup.
- [x] Review follow-up (Gemini, fix first; DECISIONS "Upgrade stop fix: review follow-up"). The owner approved the
  2 s force-exit (2026-12-17). Gateway matched by `oep_gateway_run.py`, `$Request` context on every failure, logged
  `process unreadable` refusal, visited set and non-null start times in the walk, cleanup flake fixed.
  - Tests: `upgrade-launcher-stop` 18 (5.1 and pwsh: adds still listening, missing records, orphans, not requested,
    desktop shell kept), new `launcher-exit` 2, `workspace-workers-close` 1. Affected files 3 sequential runs 21/21
    each, 2 parallel runs 58 (56 pass, 2 skipped).
  - Gates (fresh `OEP_DATA_DIR`): lint (1372 files), typecheck, scan 0 hits; full `npm test` 1610 (1604 pass, 1 fail,
    5 skipped). The failure is the known kb-server "KB Git history retains and packs only old tips…" test
    (`git update-ref --stdin`); it also fails alone and on `main` `6d5cad5` on this PC, so it is unrelated to this branch.
- [ ] Not pushed, not merged.

## 2026-12-17 · Knowledge pipeline: review fixes (branch `t3/kb-pipeline-review-fixes` from `t3/kb-pipeline` `cd155e5`, not pushed)

DECISIONS 2026-12-17 「Knowledge pipeline: review fixes」. `t3/kb-pipeline` itself is checked out in another worktree,
so the fixes are on this branch.
- [x] 1 worker reason dicts shown in the page's language; 2 large results keep `summary`/`next`, lists cut with
  totals, one shared helper prompt; 3 helper output names follow repository path rules, case collisions renamed,
  refused names are `helper-failed`/`output-invalid`; 4 only removed imports listed, with titles; 5 one Windows
  device-name set (TS and Python, compared by a test), reserved card ids refused; 6 damaged PDF page rejects the file
  only (Office bounded read: not exploitable before, kept as a pin); 7 index rebuild continues past the OCR bound;
  8 `plainPath` rethrows non-ENOENT errors; 9 `documents.ocr` in the SDK contract (`OEP-ops/sdk-patches/1.4.0/NOTES.md`);
  10 `skipped` as names everywhere, `--` before the clone remote. Each with a regression test.
- [x] Merged `t3/upgrade-stop-fix` (`c11a5ab`) and `t3/kb-server-update-ref-fix` (`492ebba`), both sides of DECISIONS
  and TASKS kept.
- [x] Gates, each with a fresh short `OEP_DATA_DIR` under `%TEMP%` and `OEP_PYTHON` with `tests/oracles/requirements.txt`:
  lint (1,470 files), typecheck, scan 0 hits; `test:app:knowledge` 175/175; `test:e2e:knowledge-page` 16/16;
  `test:e2e:knowledge-pipeline` 4/4; `npm test` 1,651 (1,646 pass, 5 skipped, 0 fail); `build:release` (release scan
  passed); `test:install` 2/2; `test:upgrade` 9/9 with `OEP_TEST_RELEASE` set to the local zip. Earlier attempts
  failed only for outside reasons, written down here: knowledge-pipeline with a 132-character data path (`git-failed`
  at clone, the known long-path item); `test:upgrade` while another session ran OEP 1.0.64 on this PC (「偵測到正在
  執行的 OEP」, 「另一項 OEP 維護作業正在執行」); it passed once that OEP had closed.
- [ ] Owner decision: the shared helper working copy accepts only `[a-z0-9._-]` names (all external helpers, chat
  included); a helper file such as `筆記.md` fails the run as `stop-unverified`. Not changed here.
- [ ] Not pushed, not merged.

## 2026-12-17 · Release 1.0.66 (branch `t3/release-1.0.66`, from `t3/kb-pipeline-review-fixes` `3480fcf`)

Content since 1.0.65 (`git log 6d5cad5..3480fcf`, plus the commits below): the new Knowledge pipeline Application
`oep.knowledge` 1.0.0 and its generic core services (design `docs/design/KNOWLEDGE_PIPELINE_APP.md`, DECISIONS S14 and
"Knowledge pipeline: review fixes"); legacy Knowledge-Base 1.2.21 (worker 1.7.6) and BI Knowledge 1.9.8 bundled and
labelled 舊版; the upgrade stop-hang fix (launcher closes workspace workers, 2 s exit, upgrader ends a lingering
launcher after a clean stop; faster installed-check); KB server long paths for hidden history refs. Not in 1.0.66
(deferred to 1.0.67, branch `t3/1066-field-fixes`): Copilot sign-in classification, installer Finish launch, issue
report via connector token, Telegram 收件 summary.

- [x] Nits (one commit each, with tests): the Knowledge page shows its own message for helper failure
  `output-invalid` (`8544ce3`, en and zh-TW); the knowledge service's `push`, `remote add`, `remote set-url` and
  `fetch` pass `--` before the remote (`6748e67`; the new contract test fails without the change).
- [x] Versions: no new bump needed, `4a6b7fa` already set them. Bundled: `Knowledge.oepapp` `oep.knowledge` 1.0.0
  (`>=1.0.66`), `Knowledge-Base.oepapp` 1.2.21 (worker 1.7.6), `BI-Knowledge.oepapp` 1.9.8 (frozen digest, same as
  1.0.65). OEP version comes from the build argument (`build:desktop -- 1.0.66`).
- [x] Release notes `docs/releases/1.0.66.md` (`fbb9169`), upgrades from 1.0.60–1.0.65.
- [x] Gates on `6748e67` / `fbb9169` (fbb9169 adds only the notes; fresh `OEP_DATA_DIR` per suite under %TEMP%,
  `ELECTRON_RUN_AS_NODE` unset, Applications built first; `.phase0` test assets copied from the review-fixes worktree):
  `build:plugin:bi` 9/9 (frozen digest), `build:plugin:kb-sources` 9/9, `build:plugin:knowledge` (175 Python tests OK),
  `build:plugin:legacy` 18/18; lint (1470 files), typecheck, scan 0 hits; `test:app:knowledge` 175/175;
  `test:e2e:knowledge-page` 16/16; `tests/e2e/knowledge-pipeline.test.ts` 4/4; KB/BI contract tests (kb-sources,
  knowledge-inbox, kb-table-rows, bi-repair-passages, kb-marketplace) 62 pass / 1 skipped (the Electron case, run
  below); `test:e2e:kb-inbox` 2/2; `test:e2e:bi-plugin` 15/15; `test:e2e:application-builders` 8/8 and
  `test:e2e:kb-sources` 7/7 on rerun; full `npm test` 1652 (1640 pass, 6 fail, 5 skipped), the six failed files rerun
  alone all pass (app-helpers 7/7, chat-workflow-preview 1/1, extract-fields 8/8, opencode-delivery 3/3, outlook-com
  6/6, project-terminal 14/14).
  Notes on the first-run failures: the PC was at 100% CPU with other sessions' tests and OEP running. All failures were
  timing: application-builders expected the ingest stage time 0–3 s and saw 「5 秒」; kb-sources' English case timed out
  opening the Git panel (known flake, see the 1.2.19 round); npm test: a helper timeout reported instead of
  output-missing, probe deadlines, a PowerShell spawn timeout and terminal/OpenCode timing asserts.
- [x] Builds: `dist/` had no old test ZIP/setup. `build:desktop -- 1.0.66` (public), then the company build with
  `--company-config`: company config present/valid; release payload scan passed (敏感資料掃描通過); 128 executables and
  libraries on the allowlist. Public setup and ZIP hashes identical in both runs.
- [x] Release tests on the ZIP (`OEP_TEST_RELEASE=dist/OEP-1.0.66-windows-x64-desktop.zip`): `test:install` 2/2 and
  `test:upgrade` 9/9, both with `OEP_TEST_ISOLATED_INSTALL=1` because the owner's own OEP 1.0.65 was running on this PC
  (Install-OEP's running-OEP guard then only looks at the tests' temp roots; the owner's OEP was not stopped);
  `test:release:determinism` 1/1; kb-marketplace contract 17/17 with `OEP_TEST_ELECTRON` set to `OEP.exe` extracted
  from the 1.0.66 ZIP; `test:plugins` 33/33 with `OEP_PREVIOUS_REF=aa80e76`.
- Artifacts (SHA-256, size in bytes):
  - `OEP-1.0.66-windows-x64-desktop-setup.exe` 73d62d14683425c1408bd2fd993c0f178a844aab689e8fd0992b47ddf479d5d6, 477028257
  - `OEP-1.0.66-windows-x64-desktop-company-setup.exe` 512f64120668c0f94c30f0eb1fc72794d40630a5c6772a11cd97b7c6b78c9dee,
    477028452 (internal distribution only; left in `dist/` of the build worktree, not copied anywhere)
  - `OEP-1.0.66-windows-x64-desktop.zip` a2735dce4b3478d8a472c44d12f4d6b1bce727493d8f71ba7a78fbead7d561c9, 932231687
  - `Knowledge.oepapp` 1.0.0 2d7814ba87c95ad4950dcfbcce58ec9f1d11ad027824e136db8e5439b35e041b, 326462
  - `Knowledge-Base.oepapp` 1.2.21 27660b4df5c4ee30e89f6004e7ec111c32c3149e3391dca27a6bf0c181431f7f, 3643585
  - `BI-Knowledge.oepapp` 1.9.8 ba3d28a739c129377bfdd9cd5a70a872f7f87a5d4f41900c8857610b4944fd8e, 3568219
  (the copies inside the ZIP have the same digests)
- [ ] Not pushed, not merged to `main`.
- [ ] Field checks on the company test PC with 1.0.66 (GUI only, synthetic data):
  - [ ] upgrade 1.0.65 → 1.0.66 completes without 「OEP 未在 30 秒內停止」; installed-check time;
  - [ ] install `Knowledge.oepapp` 1.0.0; Git missing message on a PC without Git;
  - [ ] one 加入原始資料 run with a Skill (Gateway, Claude Code, Codex) and one 匯入已做好的卡片; a rejected card shows
    its reason; 撤銷上一次;
  - [ ] a scanned PDF read with OCR;
  - [ ] grant a KB on 智能體 and query it from a Gateway conversation, Claude Code and Codex (`oep_kb_*`);
  - [ ] knowledge service: put a KB on the service, 推送, 取得更新, 從知識服務複製;
  - [ ] update legacy Knowledge-Base to 1.2.21; legacy KB and BI show 舊版.


## 2026-12-18 · Knowledge 1.0.1 (branch `t3/knowledge-1-0-1-skill-fallback`, app-only, not pushed)

`oep.knowledge` 1.0.1 for OEP 1.0.66 (no core change). DECISIONS 2026-12-18 「Knowledge 1.0.1」.

- [x] A. Any file is a Skill (no header, broken header, unknown keys); an empty file means the built-in Skill; no
  Skill check step or errors left in the flows.
- [x] B. Skill optional: the built-in general Skill.
- [x] C. 「下載範例 Skill」 (create dialog and 設定): a commented, conforming product-datasheet example.
- [x] D. Service errors in plain words; `service-protocol` reads the owner's sentence; none blocks local stages.
- [x] E. Fresh-user walk-through fixes (see the DECISIONS entry and the final report).
- [x] G–J and the owner's stage model: stage row = tabs (原始資料, 擷取卡片, 建立關聯資料庫, 產出知識庫, 推送 for linked KBs,
  設定), 全部自動執行, 執行此階段 per tab, 選用 in `selection.json`, auto-push with 重試推送, settings per KB, card
  panel with Markdown, chips and the raw text side by side.
- [x] Tests: Python, page contract, page browser (fake host), Knowledge pipeline e2e on real core, lint, typecheck.
- [ ] 1.0.3 (moved from 1.0.2): question-set testing (題庫), as a stage between 產出知識庫 and 推送 (`stageKeys` in
  `ui/kb.js`).
- [ ] Field check on the company test PC with OEP 1.0.66: install `Knowledge-1.0.1.oepapp` over 1.0.0; create a KB
  without a Skill; 全部自動執行 with Gateway and with Claude Code; 選用 on a raw file and a card; push to the
  knowledge service and an outdated service's message.
- [ ] Not pushed, not merged to `main`.


## 2026-12-18 · Knowledge 1.0.2 (branch `t3/knowledge-1-0-2`, app-only, not pushed)

`oep.knowledge` 1.0.2: the Gemini review fixes on 1.0.1. OEP compatibility unchanged (`>=1.0.66`), no core, adapter
or desktop change. DECISIONS 2026-12-18 「Knowledge 1.0.2」. Candidate: `OEP-ops/candidates/Knowledge-1.0.2.oepapp`.

- [x] ② with every card refused stops 全部自動執行 at stage 3 with a plain reason (no 「全部階段都完成了」).
- [x] No stage, load or push draws over the list or another knowledge base after ← 知識庫.
- [x] Stage 1's list is fetched again after ② and 更換 Skill (and when a knowledge base is opened again).
- [x] Failed push: 連線 (signed out, then pushes) and 取得更新 (service ahead) next to 重試推送.
- [x] 預覽轉檔文字 is cached per file (no new raw-text job per redraw).
- [x] Overlapping Evidence marks merged by the worker and clamped by the page.
- [x] Saving 名稱與說明 counts as busy; a failed rebuild does not browse; ④ clears an earlier message.
- [x] Nits: chain docstring rows, duplicate import, `raw` list checked as SHA-256s, scan coverage in the browser test,
  real-core coverage of the stage jobs and a header-less Skill.
- [x] Walk-through fixes: stage 1 names without the stored hash prefix; the store run counts OCR'd scans and the note
  says so.
- [x] Lint, typecheck, `test:app:knowledge` (212), `test:e2e:knowledge-page` (21), `test:e2e:knowledge-pipeline` (5)
  in one run.
- [ ] Field check on the company test PC with OEP 1.0.66: install `Knowledge-1.0.2.oepapp` over 1.0.1.
- [ ] Not pushed, not merged to `main`.

## 2026-12-18 · Knowledge 1.0.3 (branch `t3/knowledge-1-0-3`, app-only, not pushed)

`oep.knowledge` 1.0.3: stage 5 測試 (question sets) and the 1.0.2 review fixes. OEP compatibility is unchanged
(`>=1.0.66`), with no core, adapter or desktop change. See DECISIONS 2026-12-18 「Knowledge 1.0.3」. Candidate:
`OEP-ops/candidates/Knowledge-1.0.3.oepapp`.

- [x] 題庫 in `questions.json`, using the legacy format, committed and pushed with the KB.
- [x] 新增 / 編輯 / 刪除 in the 測試 tab; expected cards are picked from a title search.
- [x] Lenient 匯入 (legacy JSON, CSV, text) with a skipped count; 匯出 to JSON or CSV.
- [x] One button runs every question through the agent tools' retrieval and the processor chosen in 設定.
- [x] Per question: the answer, cited cards (open the card panel) and the checks. The summary reads 「N 題中 M 題符合」;
  the history keeps the last 10 scores.
- [x] Progress, cancel, and a failed question that does not stop the others.
- [x] 全部自動執行 runs 測試 only when there are questions; the score never blocks 推送.
- [x] Fixes: ② with nothing pending (`pending === 0`); ② that makes no card fails with `cards-none` and stops
  全部自動執行; a per-visit view; one raw-text job in flight per file; `shown_name` in the card panel.
- [x] Real-core pipeline test for a question-set run with the Gateway stand-in.
- [x] Lint, typecheck, `test:app:knowledge`, `test:e2e:knowledge-page` and `test:e2e:knowledge-pipeline` pass in one
  run.
- [ ] Field check on the company test PC with OEP 1.0.66: install `Knowledge-1.0.3.oepapp` over 1.0.2, then run a
  question set with the Gateway and with Claude Code.
- [ ] Not pushed, not merged to `main`.

## 2026-12-18 · Knowledge 1.0.4 (branch `t3/knowledge-1-0-4`, app-only, not pushed)

`oep.knowledge` 1.0.4: the Gemini review fixes on 1.0.3. OEP compatibility is unchanged (`>=1.0.66`), with no core,
adapter or desktop change. See DECISIONS 2026-12-18 「Knowledge 1.0.4」. Candidate:
`OEP-ops/candidates/Knowledge-1.0.4.oepapp` (SHA-256 `6450085956cb6634d5eea6daecb48d87be2896daea90fdc060488f8615e62207`,
516 392 bytes).

- [x] Prompt injection: delimited data blocks for the question, cards, expected answer and answer; block tags inside
  them neutralised; both prompts treat the blocks as data. Test: an injected card, question and answer cannot force YES.
- [x] `parse_verdict` reads the start of the first line, negatives first; unclear is 「無法判斷」, never 符合.
  `parse_answer` keeps the first `Cards:` line.
- [x] No data loss on large sets: paged `questions`, edits by id (`questions-save` `changes`), import into the stored
  set in the worker, no editing while the set is not fully loaded (reason and 重新載入題庫); the helper answer is re-read
  instead of carried in `next.input`. Tested with 2 000 synthetic questions.
- [x] `runTestStage` keeps the stage busy until the score is recorded; later writes are guarded.
- [x] A `questions.json`-only commit carries the index over to the new HEAD (no rebuild; agents see a current index),
  also checked on real core.
- [x] Page: deleting the edited question closes the editor; deleting a KB forgets its test run; 全部自動執行 reports an
  unreadable set instead of skipping 測試.
- [x] Test-stage messages give only the plain reason (no 「知識庫沒有改變」).
- [x] Flaky `KeyError: 'changed'`: the fake core's Git stat-cache race, fixed with a regression test.
- [x] Walk-through of stage 5 on the fake host: no 「0 題」 while the set is not loaded; a short reason next to 執行此階段.
- [x] One full run on `c02f235`: lint (1 478 files), typecheck, `test:app:knowledge` (238), `test:e2e:knowledge-page`
  (32/32), `test:e2e:knowledge-pipeline` (6/6, real sandboxed worker, AppContainer available).
- [ ] Field check on the company test PC with OEP 1.0.66: install `Knowledge-1.0.4.oepapp` over 1.0.3, edit a question
  (no index rebuild), import a large set, run it with the Gateway and with Claude Code.
- [ ] Core follow-up to consider (not in this release): `repo.apply` uses `git add -A`, which could miss a same-size
  rewrite within one timestamp tick (DECISIONS 1.0.4, last item).
- [ ] Not pushed, not merged to `main`.

## 2026-12-18 · Knowledge 1.0.5 (branch `t3/knowledge-1-0-5`, app-only, not pushed)

`oep.knowledge` 1.0.5. OEP compatibility unchanged (`>=1.0.66`), no core change. See DECISIONS 2026-12-18
「Knowledge 1.0.5」. Candidate: `OEP-ops/candidates/Knowledge-1.0.5.oepapp` (SHA-256
`5d974c2be0fe43fa5811bfdfa7593d9d5bf58540d6d71156b5055d97acd6bf41`, 2 329 701 bytes; larger than 1.0.4 because it
carries pdf.js).

- [x] Stage 1 two panes: file list with 選用 and state on the left; 預覽 / 原始碼 / 用系統開啟 on the right. HTML
  (sanitised, `sandbox=""`), PDF (bundled pdf.js), images, Markdown and text inline; Office as converted text plus
  用系統開啟. Card citations open the same view.
- [x] `raw-bytes` worker op, ranges of 128 KiB, per-sha256 cache, resume, 「載入預覽」 above 1 MiB, a note while core's
  20-jobs-a-minute limit makes the page wait.
- [x] Stage 4 「資料庫內容」: tables with counts, sortable paged rows, one read-only SQL query (writes, ATTACH and several
  statements refused; 500-row cap note).
- [x] Deleting a KB clears its test history.
- [x] Tests: Python (`test_page_105.py`), fake-host browser tests (two-pane preview, ranged large file, database view),
  real-core pipeline (raw-bytes, db ops, and a PDF preview in OEP's real app frame).
- [x] Walk-through as a new user on the fake host; fixed the fake core calling a typo a write.
- [x] One full run on `abe5445`: lint (1 478 files), typecheck, `test:app:knowledge` (250), `test:e2e:knowledge-page`
  (35/35), `test:e2e:knowledge-pipeline` (6/6).
- [ ] Field diagnosis: stage 2 made zero cards from real PDFs on the test PC (root cause not yet received).
- [ ] Core follow-up to consider: a page-side byte read (so a preview does not cost jobs), and Office preview for app
  pages.
- [ ] Field check on the company test PC with OEP 1.0.66: install `Knowledge-1.0.5.oepapp` over 1.0.4.
- [ ] Not pushed, not merged to `main`.

## 2026-12-18 · Knowledge 1.0.6 (branch `t3/knowledge-1-0-6`, app-only, not pushed)

`oep.knowledge` 1.0.6. OEP compatibility unchanged (`>=1.0.66`). See DECISIONS 2026-12-18 「Knowledge 1.0.6」.

- [x] Stage 5 answers: no copyable reply line; placeholder or empty answers fail with a plain reason.
- [x] Zero cards: per-file outcomes and counts in stage 2, 「改用內建通用 Skill 重新擷取」, example Skill named and
  headed as datasheet-only, built-in Skill by default.
- [x] Card section order and citation variants normalised instead of refused.
- [x] New KB listed at once (建立中…); stage labels refreshed after every stage and run.
- [x] Stage 5 question set bundled with browse; loading/saving/importing and job-limit wait shown.
- [x] Stage 4 change line reworded; stage 6 always shown with 放到知識服務 for local KBs.
- [x] Database viewer redesigned in the sqlite-web style (結構 | 內容 | 查詢), read-only.
- [x] 1.0.5 review findings B1–N12 fixed with tests.
- [x] One full run on `1481d21`: lint (1 488 files), typecheck, `test:app:knowledge` (273), `test:e2e:knowledge-page`
  (42/42), `test:e2e:knowledge-pipeline` (6/6, real sandboxed worker).
- [x] First candidate (SHA-256 `4667a641…`), replaced once, before any install, after the second review.
- [x] Second review of 1.0.6 (Changes requested), each fixed with a test: release copies of the Knowledge pdf.js
  accepted by digest (`scanReleaseEntry` shared with build-release); `fit_answer` stops after a shrunk first row;
  card detail fitted to the frame with a notice and 開啟完整卡片檔案; `db-schema` cut by measured size; no query time
  limit (step budget kept, 取消 or a new query cancels, checked on real core); start-wait cleared in `finally`; export
  keeps its own result; create service failure kept in `view.error`; `_Stopped` removed; stage 2 outcome next to the
  file name.
- [x] One full run on `187bec8`: lint (1 489 files), typecheck, `npm run scan` (0 hits), `test:app:knowledge` (283),
  `test:e2e:knowledge-page` (47/47), `test:e2e:knowledge-pipeline` (6/6), release-scan contract test (5/5).
- [x] Re-check of the second review: a cancel while `jobs.start` is still answering now sends `jobs.cancel`, and a
  busy-start wait ends at once on cancel; an earlier `columnsCut` is kept; a card is marked `cut` only when its
  sections were cut. Each with a test that fails on the old code.
- [x] One full run on `3790b20`: lint (1 489 files), typecheck, `npm run scan` (0 hits), `test:app:knowledge` (284),
  `test:e2e:knowledge-page` (49/49), `test:e2e:knowledge-pipeline` (6/6), release-scan contract test (5/5).
- [x] Candidate (replaced again before any install): `OEP-ops/candidates/Knowledge-1.0.6.oepapp` (SHA-256
  `85bf6840627f8ba0bb4ec75703c79b43e73b02357656046f6f7b4ad9e9bc7835`, 2 409 763 bytes).
- [ ] Field check on the company test PC with OEP 1.0.66: install `Knowledge-1.0.6.oepapp` over 1.0.5.

## Data Applications design (2026-12-18, branch `t3/data-apps-design`)

Design: [DATA_APPLICATIONS](design/DATA_APPLICATIONS.md). No product code.
- [x] Design draft: core records store with history and undo, write tools, app bots, shared intake routing and
  unattended jobs (with Knowledge Telegram), schedules, connections; SDK `data-app` template; Skill rewrite; four apps.
- [x] Owner answers to most §8 questions (2026-12-18, DECISIONS 「Shared app intake and unattended jobs」).
- [x] Confluence: self-hosted Server/DC, PAT Bearer, Windows trust store for a private CA (owner, 2026-12-18).
- [x] 官網資訊: product information only, daily, addresses entered in 設定, synthetic site in tests (owner, 2026-12-18).
- [ ] Owner confirmations still open: app connections for tokens; 業務訪談 retirement leaves existing assistants.
- [ ] Gemini review of the design.
- [x] Align §3 with `docs/design/KNOWLEDGE_TELEGRAM_INTAKE.md`: merged into
  [APP_INTAKE_AND_UNATTENDED_JOBS](design/APP_INTAKE_AND_UNATTENDED_JOBS.md) I1–I6 (branch `t3/apps-intake-design`).
- [ ] Implementation: 1.0.68 (core A, A8 hand-off, A9, A11, core C moved from 1.0.69, SDK, Skill, 名片, 拜訪記錄,
  A12, 公司 AI 助理, ≈ 26 h), 1.0.69 (開發看板, 官網資訊, ≈ 5 h). Estimates per DATA_APPLICATIONS §7 revision 4.

## 公司 AI 助理 design (2026-12-18, branch `t3/ai-assistants-app-design`)

Design: [AI_ASSISTANTS_APP](design/AI_ASSISTANTS_APP.md), §5 (5) of DATA_APPLICATIONS. No product code.
- [x] Design: connection (C2/C3), settings page, `oep_aiassist_list` / `oep_aiassist_ask`, follow-up sessions with a
  20-session cleanup, Telegram through the main agent, error messages, tests with a fake Onyx server, estimate.
- [x] Move core C1–C3 from 1.0.69 to 1.0.68; add A11 (repository-free tool jobs with connections); revise totals.
- [x] Owner answers to AI_ASSISTANTS_APP §10 (2026-12-18): budget kept in 1.0.68, none exposed by default, 20 sessions,
  `oep.aiassist`, no bound bot, identity notice only.
- [x] Gemini review of `90e8696` (changes requested) and revision 2 fixes: shared main slot, A12 Telegram wiring and
  knowledge toggle, A11 `stage`/`runTool`, ledger order and bounds, error codes, result size, A10 data folder.
- [x] Owner decision on A10 (2026-12-18): data kept on uninstall unless the unchecked 「同時刪除這個應用程式的資料」 box is
  ticked; credentials always deleted; `oep.aiassist` empties its ledger itself when the connection is gone or changed.
- [x] Gemini re-check of `9d4e677` (changes requested) and revision 3 fixes: `jobs.changed` for main-slot tool jobs,
  `undefined` to both `slotFree` and `launch` with OCR gated on `!tool`, full C3 code list, no DELETE to a new host,
  `ApplicationTools` filter, page cancel path noted for the later budget removal.
- [ ] Gemini re-check of revision 3.
- [ ] Fixture capture: one anonymized live reply (answer, citations, model, error body) from the company platform.
- [ ] Implementation in 1.0.68 (≈ 3.5 h app + 1 h A11 + 0.5 h A12 + 0.5 h C3 codes + 0.5 h review, on the moved C1–C3).

## Shared app intake and unattended jobs, OEP 1.0.67 (2026-12-18, branch `t3/apps-intake-design`)

Design: [APP_INTAKE_AND_UNATTENDED_JOBS](design/APP_INTAKE_AND_UNATTENDED_JOBS.md), with
[KNOWLEDGE_TELEGRAM_INTAKE](design/KNOWLEDGE_TELEGRAM_INTAKE.md). No product code.
- [x] Merge the Knowledge Telegram (G1–G5) and data-apps (B1–B5) core proposals into I1–I6 (I7 added later); record owner decisions.
- [ ] Gemini review of the merged design.
- [x] Owner revision (2026-12-18): background runs use the KB's 預設處理方式; add I7 helper tasks without the page.
- [ ] 1.0.67 implementation (≈ 16.5 h): pending field fixes; core I1–I7 with tests; Knowledge Telegram intake (next
  free Knowledge version, expected 1.0.7); review round; build; owner field test.
- [ ] Not pushed, not merged to `main`.

## Test Solution 卡片 `oep.testsolution` 1.0.0 (2026-12-18, branch `t3/testsolution-app`)

Design: [TESTSOLUTION_APP](design/TESTSOLUTION_APP.md). Phase 1 = design only; no product code. The company kit and
its output never enter this repository; fixtures are synthetic.
- [x] Design: workspaces as app repositories in the package layout, settings with tool steps, conversion by the app,
  helper drafting with review and approve, kit tools in the worker, lenient card index, generic gap rules, five
  read-only `oep_testsolution_*` tools, split viewer, export with 「包含原始檔案」, core gaps T1–T9, tests, estimate.
- [x] Owner answers to TESTSOLUTION_APP §13 (2026-12-18): worker runs kit tools, helper drafts; `oep_testsolution_*`;
  app converts all types; export adds `skills/` and `testsolution.json`; OEP 1.0.67, no 1.0.66 preview; no Gateway
  drafting.
- [x] Gemini review of `bbb6478` (changes requested) and revision 2: data-pack libraries (T4), complete T5, async
  streaming `files.export` (T6), kit runner hardening, `read_source` tool, auto index rebuild, helper-copy limits,
  viewer fixes, T10, estimate ≈ 46 h.
- [x] Gemini re-check of revision 2 (changes requested) and revision 3: T10 dropped (owner), T4 Pillow licence,
  absent pack and exclude filter, C stdio flush and RPC guard, export job slot and page link, browser-mode save
  dialogs, OCR timer and `files.pick` abort, full helper-copy path rules, estimate ≈ 50.5 h.
- [x] Gemini re-check of revision 3 (no blockers) and revision 4: separate commit and index locks with abort after
  acquiring, six-attribute RPC guard with a failure-proof restore, full `files.export` file scope (desktop shell,
  routing, suggested name, allowlists), signal form, verbatim regex and `dot-` length, T11 bridge rate 600 per 60 s,
  estimate ≈ 53.5 h.
- [x] Gemini re-check of revision 4 (one blocker) and revision 5: both repository locks by default for every changing
  operation (export and index-only apply narrowed), `.index` pathspec exclude, `is not None` restore checks, export
  dialog titles, estimate ≈ 54.5 h.
- [ ] Gemini re-check of revision 5.
- [ ] Core for OEP 1.0.67: T1 `helpers.run` output types, T4 Python data pack for app workers (PyYAML, python-pptx,
  Pillow with licence and notices, XlsxWriter, closure check, exclude filter), T5 no job timers (incl. OCR timer and
  `files.pick` abort), T6 `files.export`, T7 UTF-8 workers, T11 bridge `jobs.start` rate (≈ 18.5 h with tests).
- [ ] App 1.0.0 (≈ 36 h incl. S0): S0 spike, A1–A8 of §12; owner field test with the real kit on the company test PC
  only.
- [ ] 1.0.68: dedicated bot through A6 bot templates and A12 Telegram tools.
- [x] Design approved by the Gemini re-check of revision 5 and merged to `main` (2026-12-18).

## Several maintainers of one Knowledge KB, OEP 1.0.67 + Knowledge 1.0.8 (2026-12-18, branch `t3/kb-merge-design`)

Design: [KNOWLEDGE_MULTI_MAINTAINER](design/KNOWLEDGE_MULTI_MAINTAINER.md); decision in DECISIONS 2026-12-18
「Several maintainers of one Knowledge KB」. No product code.
- [x] Design: file-level three-way merge on pull (no half-merged working tree), merge state, cancel and crash
  recovery, push flow 「先取得更新再推送」, undo and history, knowledge service checked (no change), core calls, app
  page, worker, help text, older-core fallback, tests, estimate.
- [x] Owner addition (2026-12-18): card conflicts merged by AI with a default or per-KB merge Skill (`skill/merge.md`),
  applied without approval, reviewed afterwards with 改用我的 / 改用對方的; fallback to manual when the card check fails.
- [x] Owner answers to §15 (2026-12-18, all as recommended).
- [x] Gemini review of `dbf0f60` (changes requested) and revision 2 fixes: serialized recovery and failed-checkout
  restore, merged-tree and full SHA-256 staging, per-call cancellation core fix, helper merge one card per round trip,
  Gateway details, raw alias correction, locks, merge bases, `.index/`, sizes, page cases.
- [x] Gemini re-check of revision 2 (changes requested) and revision 3 fixes: page cancel mapping in `ui/core.js`,
  `basesDiffer`, `jobs.start` cancel via `jobs.cancel`, paused summary with `skip`, helper pause and bounded staging,
  streaming `hashBlob` with an atomic map, nits.
- [x] Gemini re-check of revision 3 (no blockers) and revision 4 fixes: helper pause keeps `{ code, params }`, `merge`
  taken on entry, fallbacks accumulate, merge chain checks `mergeId` instead of HEAD.
- [x] Gemini re-check of revision 4: approved (2026-12-18).
- [ ] Core in OEP 1.0.67 (≈ 10 h incl. per-call cancellation and tests 1–10k).
- [ ] Knowledge 1.0.8 with the Telegram intake (≈ 10.5 h incl. tests 11–30); integration gate with two data folders
  and a local kb-server (≈ 2 h incl. review). Total ≈ 22.5 h.
- [x] Design merged to `main` (2026-12-18).
