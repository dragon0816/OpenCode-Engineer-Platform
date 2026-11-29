# OEP Doctor 與聊天自助服務

提案 · 目標 OEP 1.0.18 · 基準為本機 `main` 的 1.0.17（`4df82c05c8dcf8f9bbcc5baa019ac93ed4c413d8`）。本文件描述預計行為，供擁有者審議。 [已核定的自助服務與 Skills 範圍](../DECISIONS.md#2026-11-29-company-internal-skills-dropped-oep-self-service-assistant-oep-doctor-planned-owner-decision)

## 1. 在聊天中了解 OEP

主智能體遇到「OEP 怎麼用？」就查隨版本發行的說明。例如您問「新專案會存在哪裡？」，回答應指出「設定 → 專案與資料夾 → 專案根目錄」，並附上目前版本的說明段落。若您問「我這台的設定有生效嗎？」，再讀取這台電腦的去識別化狀態。

建議用 `oep_docs_search` 查詢發行包內的唯讀文件索引。啟動 OEP 後，離線也能查。這個索引跟著程式版本更新與回退，引用顯示文件名稱、段落、版本，點開即可在本機閱讀。一般使用者知識庫仍依原有授權查詢。Doctor Skill 只提供問診步驟，產品規則以隨版本發行的文件為準。

| 隨發行包提供的內容 | 同步方法 |
| --- | --- |
| 快速開始、同事安裝與使用、外掛開發指南 | 使用 `docs/guides/` 下這三份原始 Markdown。發行前校對 Web 與桌面版的步驟。 |
| 設定與能力導覽 | 新增 `docs/guides/OEP_設定與能力.md`，說明模型、搜尋、讀網頁、專案與資料夾、Skill、外掛、Workflow、知識庫、MCP、市集與版本功能開關。以畫面詞彙、權限表與測試核對。 |
| 安全模型 | 新增 `docs/guides/OEP_安全與權限.md`，說明擁有者核准、寫入範圍、資料分級、對外資料、憑證存放與外部幫手隔離。以公開架構決策和現行程式核對。 |
| 維護、安裝與故障排除 | 納入 `docs/OPERATIONS.md` 的公開操作段落、`docs/RELEASE_CHECKLIST.md` 的公開維護段落，以及該版經維護者審查的版本說明。 |
| FAQ | 新增 `docs/guides/OEP_FAQ.md`，收錄首啟、健康狀態、核准卡片、連線、備份、匯出與回退的常見問答，引用上述章節及 Doctor 的原因碼。 |

發行建置用明確的文件與章節清單產生索引，記錄 OEP 版本、來源 commit、章節識別碼和內容雜湊。三種發行包使用同一份索引。CI 驗證文件存在、引用可開啟、索引可重建，並掃描實際打包的文字。新功能、畫面名稱或安全規則變更時，同一個 PR 一起更新說明。維護者在發行前抽查雙語問題和敏感資料掃描結果。 [快速開始](../guides/OEP_快速開始.md) · [同事使用指南](../guides/OEP_同事安裝與使用指南.md) · [外掛開發指南](../guides/OEP_外掛開發指南.md) · [維護手冊](../OPERATIONS.md) · [發行清單](../RELEASE_CHECKLIST.md)

## 2. 從聊天準備專案與安裝

您可以說「建一個測試報表專案」，或「把我剛附上的檔案裝成 Skill」。聊天會顯示一張待確認卡片。點「查看」會進入現在的專案精靈、安裝、匯入或核准畫面。畫面會顯示來源和接下來的動作，您按下原本的按鈕後，OEP 才會寫入設定、建立資料夾、複製儲存庫、安裝或訂閱。需要連外下載的項目，卡片先請您確認取件來源，再於既有畫面核對取得的內容。聊天文字裡的「同意」、市集審核結果及模型工具回覆都無法代替擁有者點擊。

| 聊天工具 | 來源 | 擁有者看到的現有操作 | 常見失敗訊息 |
| --- | --- | --- | --- |
| `oep_prepare_project` | 專案根目錄、擁有者已選的現有資料夾，或 Git URL 加選填目的地 | 專案精靈的最後確認顯示專案／助理名稱、資料夾與預計動作（建立、使用、複製），以及將適用的寫入與審查規則。 | 「專案根目錄無法使用，請在設定重新選擇。」／「資料夾已變更，請重新確認。」／「無法複製儲存庫，請檢查網址及 Git 存取權。」 |
| `oep_prepare_skill_install` | 本機 Skill ZIP 或資料夾、HTTPS ZIP、市集 | 能力 → Skills → 匯入或市集安裝，顯示名稱、來源、版本、檔案摘要與同名狀態。市集使用既有確認。安裝後由擁有者在能力頁決定授權給哪位助理。 | 「這個檔案不是可匯入的 Skill。」／「同名 Skill 已安裝，請在能力頁查看。」 |
| `oep_prepare_plugin_install` | 本機或 HTTPS `.oepplugin`、市集 | 外掛原有同意畫面顯示套件版本、雜湊、發布者、權限、收件與事件設定、資料範圍和相容性。市集加列審核狀態。相容性例外仍要另外按原有選項。 | 「外掛完整性檢查失敗。」／「這版外掛與目前的 OEP 不相容，請在安裝畫面查看。」 |
| `oep_prepare_workflow_install` | 本機或 HTTPS Workflow 定義檔、市集 | 能力 → Workflow → 匯入或市集安裝，顯示版本、步驟、輸入、外部動作與資源需求。接著在原有預覽及核准畫面核准該版本，另行指定助理。市集若要求模型使用同意，保留原有選項。 | 「Workflow 定義無法匯入。」／「同版 Workflow 的內容不同。」／「預覽未通過，請修正後再核准。」 |
| `oep_prepare_knowledge_install` | 本機或 HTTPS `.oepkb`、Git 訂閱（HTTPS 或擁有者選的本機 Git 資料夾）、市集 | 能力 → 知識庫的原有匯入／市集安裝，顯示標題、來源、版本、訂閱或單次匯入、資料分級及模型取用選項（如適用）。Git 開既有訂閱表單，顯示來源與持續查更新的行為，讓擁有者核對簽章公鑰和指紋、填憑證後按訂閱。改版後依原規則重新給予知識庫讀取權。 | 「知識庫套件無法驗證或匯入。」／「Git 訂閱缺少可信的簽章公鑰。」／「Git 訂閱簽章無法驗證，請確認來源。」 |
| `oep_prepare_mcp_install` | 本機或 HTTPS MCP JSON 描述檔、直接 HTTPS 伺服器網址、市集 | 設定 → 外部工具 → 能力 → MCP 的既有新增／匯入表單，顯示傳輸方式、遠端目的地或本機程式、資料與副作用。由擁有者選本機執行檔、填密鑰、測試連線、儲存、信任與授權助理；有變更待套用時用原有重啟按鈕。市集保留本機同意。 | 「MCP 設定格式不支援。」／「請選擇已安裝的本機程式或補齊連線憑證。」／「測試失敗，請在 MCP 畫面查看狀態。」 |

本機單步匯入有些直接使用檔案選擇或「匯入」按鈕。從聊天帶入選好的內容時，沿用該畫面的提交按鈕，先呈現摘要再由擁有者點擊，避免自動送出。市集若還未開放外掛或 MCP，顯示「目前的市集未提供這類項目」，並提供本機匯入入口。安裝請求的完整欄位、共用失敗與紀錄規則見英文附錄。 [專案建立](../../apps/adapter/src/http/agents.ts) · [能力匯入](../../apps/adapter/src/http/capabilities.ts) · [外掛同意](../../apps/adapter/src/plugins/http.ts) · [Git 訂閱表單](../../apps/web/src/knowledge-git.js) · [市集合約](MARKETPLACE_PLUGIN_MCP_CONTRACT.md)

專案沿用 1.0.17 的規則。預設根目錄是 `Documents\OEP Projects`，也可使用設定中的本機根目錄。直接建立時用專案名稱，複製時用儲存庫名稱，並沿用 Windows 合法名稱與數字尾碼。已選資料夾沿用現有用途與驗證，Git 克隆目標須符合原本的空目錄及安全路徑規則。Git 只接受現有支援的 HTTPS／SSH，透過原有受控 Git 啟動與密鑰儲存。若預覽後名稱、根目錄或路徑改變，更新畫面後請您重新確認。專案產物仍受專案資料夾與寫入審查規則約束。 [專案路徑解析](../../apps/adapter/src/runs/project-creation.ts) · [專案與資料夾設計](ASSISTANT_PROJECT_FOLDER.md)

## 3. OEP Doctor

您問「為什麼這個 MCP 剛重開就失敗？」，Doctor 先取得該次重啟後的狀態，再說明已知原因、證據時間和下一步。若只有一次失敗，它會明講目前能確認到哪裡，讓您點開設定重測。即使 Gateway 無法回應，仍可由「設定 → 關於 → OEP Doctor」讀取本機診斷和匯出；聊天說明在模型可用時提供。Doctor Skill 透過固定的唯讀工具取資料，實際修復由您在既有設定或維護畫面操作。

每個檢查只回傳預先定義的欄位。所有區塊都省略金鑰、帳密、Cookie、含憑證的網址與網址參數、機器與人員識別、私人路徑、文件與對話內容。表中列出各區塊另外排除的資料。`#doctor=<target>` 是提案中的站內連結，可聚焦既有設定，或從設定帶到管理該能力的畫面。所有連結只開頁與定位。

| 檢查與連結目標 | 收集 | 額外省略 | Doctor 提示的操作順序 |
| --- | --- | --- | --- |
| Gateway、模型、健康 `#doctor=gateway` → 設定 → 模型提供者 → 公司 Gateway | 是否已設定、最近健康結果與時間、延遲區間、已核准與可用模型數、預設模型是否可用、失敗類別（認證、連線、逾時、模型不可用） | Gateway 主機、私有模型名稱與別名、標頭、請求及回覆 | ① 開啟連線設定。② 在原表單核對憑證並按測試。③ 成功後重新整理模型，選取已核准的預設模型。④ 若顯示待套用，使用原畫面的儲存與套用。 |
| 搜尋 `#doctor=search` → 設定 → 模型提供者 → 搜尋設定 | 預設搜尋來源與備援順序、Bing 最近一次結果類別（含限流）、SearXNG 套件／程序／健康與最後測試、Gateway 搜尋工具數及預設是否有效 | 查詢文字、結果、站點、瀏覽 session、Gateway 搜尋工具自訂名稱 | ① 確認目前來源。② Bing 限流先等候，或在設定選既有備援。③ SearXNG 用設定的測試確認服務。④ Gateway 先確認連線，再重新整理工具及儲存預設。 |
| 專用 Edge 讀網頁 `#doctor=web-reading` → 設定 → 執行環境 → 網頁讀取（新增定位） | Edge 是否偵測到、受管瀏覽器與控制連線狀態、專用設定檔占用、是否正在等您接手、最近讀取結果類別 | URL、分頁、標題、HTML、截圖、瀏覽紀錄、使用者設定檔、控制連線地址 | ① 確認 Edge 存在。② 完成或結束畫面上的接手程序；若顯示設定檔被占用，只關閉 OEP 的專用視窗。③ 重試讀取一個公開頁面。 |
| 設定 `#doctor=settings` → 設定 → 執行環境（再連至相關分類） | 功能開關、目前模式、限制區間、設定結構版本、儲存與生效是否一致、是否等待重啟 | 自訂文字、帳戶、工作區及專案路徑、環境變數值或整份設定檔 | ① 打開受影響的設定。② 確認開關、值與適用範圍。③ 用原有儲存或套用。④ 若重新連線後仍顯示失敗，從關於查看診斷。 |
| 外部幫手 `#doctor=helpers` → 設定 → 模型提供者 → 外部幫手 | 每個幫手的預覽／啟用、安裝、隔離、登入狀態、版本、最後檢查與 `issue` | CLI 路徑、Windows 帳號、登入網址、令牌、密鑰、CLI stdout/stderr；精確命令留在擁有者畫面 | ① 依下表處理原因。② Windows 設定完成後在 OEP 按「重新檢查」。③ 隔離已驗證後從原畫面登入並啟用。 |
| 市集與憑證 `#doctor=marketplace` → 設定 → 整合 → 市集連線（連到既有市集畫面） | Portal／Bridge 連線、登入狀態、項目類別可用性、憑證是否可信／變更／過期、最近同步時間與失敗類別 | 內部主機、憑證主體／SAN／原始資料與指紋、成員名、可見商品清單、登入資訊 | ① 打開市集連線。② 離線先確認網路，登入失效時重新登入。③ 憑證異動先向發布方核對指紋，再從既有畫面更新信任。④ 重新整理市集。 |
| 外掛與信箱 `#doctor=plugins` → 設定 → 整合 → 能力 → 外掛（新增入口） | 外掛數、啟用與完整性狀態、相容性、等待擁有者／執行／失敗筆數、上限、略過筆數與原因類別 | 外掛自訂名稱、設定值、事件內容、表單、郵件、來源人員和原始錯誤 | ① 打開外掛或收件匣。② 核對版本與權限，處理待確認事件或配額。③ 中斷且結果未知時先在原畫面核對是否已處理，再由您決定是否重送。 |
| MCP `#doctor=mcp` → 設定 → 外部工具 → 管理 MCP | 傳輸類型、啟用／信任／助理授權、最後測試的時間、結果和工具數；目前套用版本、重啟世代、首次聊天的階段及有無模型呼叫 | 名稱、端點、執行檔與參數、工作目錄、OAuth 資料、工具內容、stdout/stderr | ① 查最近測試和待套用變更。② 用原畫面測試連線，核對信任及助理授權；必要時重啟。③ 等就緒後手動送一次低風險測試。④ 若重開第一回合仍失敗，匯出該次重啟的摘要。 |
| 安裝與升級 `#doctor=maintenance` → 設定 → 關於 → 安裝與升級（新增區塊） | `maintenance.log` 的已知失敗原因與最後成功事件；`upgrade.journal.json` 的版本、階段、回退結果與已知備份存在狀態 | 原始日誌、原始 journal、路徑、備份雜湊、自由文字、遷移明細 | ① 若維護執行中先等候；服務未停時用原有「停止服務並結束」。② 若清單、ZIP 或 SHA-256 驗證失敗，重新取得發行包並核對；若備份或磁碟失敗，先處理空間或備份。③ 遷移、比對或回退失敗時看目前版本與備份狀態，用維護手冊的回退流程；狀態不明時匯出診斷給支援。 |
| 磁碟與備份 `#doctor=backups` → 設定 → 關於 → 磁碟與備份（新增區塊） | OEP 資料、安裝、已知備份目的地的可用空間區間，最近備份時間、存在及清單驗證狀態、維護中的鎖定狀態 | 磁碟代號、卷標、目錄名、所有檔名、備份內容及其清冊 | ① 查看缺空間的用途。② 在 Windows 選擇可清理的資料或可用備份目的地。③ 依維護手冊停止 OEP 後備份，確認結果。④ 回復前核對備份版本和清單。 |
| 版本 `#doctor=versions` → 設定 → 關於 | OEP、OpenCode、桌面殼層／Node、Web 資料庫結構、文件索引、預設 Skills 世代、安裝型態與發行通道 | 安裝路徑、機器名稱、硬體序號、任意套件清單 | ① 比對關於頁的程式與文件版本。② 若不相符，核對目前啟用的發行包。③ 套用可信的同版修復或正式升級，重啟後再看。 |

MCP 首回合失敗已有 1.0.16 的現場紀錄，該次無模型呼叫，後續回合成功。原因仍待查。1.0.18 記錄每次啟動的隨機世代、broker 與 agent runtime 的就緒狀態、首次合法聊天進入的階段、是否嘗試呼叫 Gateway、是否已進入工具階段，以及下一回合是否恢復。若證據顯示請求在 broker 或 runtime 就緒前即離開，才標記「啟動尚未就緒」。若只看到首回合失敗且無模型呼叫，顯示「發生於重啟後首回合，原因待查」。等就緒後由擁有者手動重試，避免重放可能已產生副作用的回合。 [既有故障紀錄](../HANDOFF.md#2026-11-29-mcp-live-test-with-the-owners-mxo-ai-mcp-desktop-1016) · [就緒測試](../../tests/contract/opencode.test.ts)

維護檢查讀取受控位置與固定事件。1.0.17 舊版紀錄用固定字樣比對，歸類為服務／鎖、發行驗證、路徑或權限、磁碟、備份、遷移、資料比對、啟用版本、回退或 `unknown`。新版維護程式另記原因碼，對照 journal 的 `prepared`、`committed`、`restoring`、`rolledBack` 及是否尚在執行；早於 journal 建立的問題仍可由日誌分類。若資料不存在或矛盾，顯示未知並保留已知的最近狀態。 [維護原因來源](../../scripts/windows/OEP-Maintenance.ps1) · [升級流程](../../scripts/windows/Upgrade-OEP.ps1) · [回退流程](../../scripts/windows/OEP-Upgrade.ps1)

### 外部幫手原因與安裝命令

| 現有 `issue` | 操作順序 |
| --- | --- |
| `setup` | ① 開啟外部幫手狀態。② 準備該幫手的官方本機檔案並核對來源。③ 要求 OEP 準備命令，複製後在 Windows 系統管理員視窗執行。④ 回設定重新檢查。 |
| `busy` | ① 等正在進行的幫手工作完成。② 只重測有問題的一列；批次重查由 UI 逐一送出。 |
| `mismatch` | ① 核對 OEP 的資料目錄和幫手安裝資料。② 由擁有者選檔重新計算版本與 SHA-256。③ 同一帳號及資料目錄用新版腳本重新設定；若目錄或帳號更換，按原維護文件先移除舊隔離再重建。④ 重新檢查。 |
| `probe` | ① 確認隔離存取檢查失敗。② 走本版管理員安裝流程修復。③ 再檢查；若仍失敗，匯出診斷給支援。 |
| `timeout` | ① 等待其他工作結束。② 手動重查一次。③ 若持續逾時，匯出問題回報包。 |
| `failed` 或未知 | ① 對照 OEP 與幫手版本。② 在設定重新檢查。③ 匯出問題回報包。 |

當您要求「幫我產生 Codex／Claude Code／Cursor／Gemini 的系統管理員命令」，聊天會開啟擁有者專用的「準備安裝命令」畫面。可信任的 UI 使用其讀取的真實安裝根與資料根，讓您選擇來源檔。它從已核驗來源的本機 CLI 版本資料與實際位元組計算 pin，並顯示包含完整實際路徑、版本及雜湊的命令供複製。讓 OEP 使用哪個 CLI 檔由您選定；如果只有 shim、版本無法核對，或缺少 Cursor ZIP、Gemini tarball／Node，畫面會指出所缺的檔案。SHA-256 用來鎖定已核對的來源。請在 64 位元 Windows PowerShell，以執行 OEP 的同一 Windows 帳號提升權限後執行。 [Codex／Claude 安裝](../reviews/PHASE3I_MODEL_SOURCES_REPORT.md#owner-setup-and-removal) · [Cursor 安裝](../reviews/PHASE3I_CURSOR_AGENT_REPORT.md#owner-verification-on-a-disposable-windows-host) · [Gemini 安裝](../reviews/GEMINI_CLI_HELPER_REPORT.md) · [實際腳本參數](../../scripts/windows/Setup-OEPExternalHelper.ps1)

### 問題回報包

在「設定 → 關於 → OEP Doctor → 問題回報包」選擇要匯出的區塊，先預覽摘要，再按「下載問題回報包」。預設包含 OEP 版本與發行型態、選取的去識別化診斷、近 24 小時的維護原因與 MCP 啟動事件摘要。需要縮小範圍可取消特定區塊。產物是一份 ZIP，包含 `README.txt`、`diagnostics.json` 和去識別化的 `events.json`。匯出使用與 Doctor 相同的欄位白名單，再移除安裝實例標識、固定識別碼與精確時間。問題回報包由您下載並交給支援人員。若聊天連不上，仍可在設定匯出；若 OEP 服務本身無法啟動，可用本版提供的本機維護入口匯出維護、版本和備份摘要。

## 4. 1.0.18 預設 Skills

提案將下列 21 項隨發行包安裝，首次安裝時預設提供給主智能體。已安裝的同名 Skill 保留。把 `simplify` 在 OEP 發行包中登記為 `slim-simplify`，讓新安裝與升級共用同一識別名稱；資料夾、`SKILL.md` 的 `name` 及相關引用一併對齊。其他碰撞先用來源前綴在打包時解決。如擁有者已有同一個發行名稱，當次種入略過並顯示「已保留您的同名 Skill」。

| 來源與候選 pin | 1.0.18 內容 |
| --- | --- |
| `alvinunreal/oh-my-opencode-slim` · MIT · [`45e2de3e607d61d43f2fc5c4ccedb6427bcd4127`](https://github.com/alvinunreal/oh-my-opencode-slim/tree/45e2de3e607d61d43f2fc5c4ccedb6427bcd4127/src/skills) | `oh-my-opencode-slim`、`clonedeps`、`codemap`、`worktrees`、`deepwork`、`reflect`、`verification-planning`、`step-back`、`simplify`（發行名 `slim-simplify`）、`deanchor`、`ai-estimates` |
| `anthropics/skills` · Apache-2.0（此子目錄） · [`e4bb5d960d87126ff3b3a8af1a104b7db67560ba`](https://github.com/anthropics/skills/tree/e4bb5d960d87126ff3b3a8af1a104b7db67560ba/skills/frontend-design) | `frontend-design` |
| `OthmanAdi/planning-with-files` · MIT · [`fcd8e8c6657043b540e92665af2dff56237aa221`](https://github.com/OthmanAdi/planning-with-files/tree/fcd8e8c6657043b540e92665af2dff56237aa221/skills/planning-with-files) | `planning-with-files` |
| `obra/superpowers` · MIT · [`22f0b463e7a5e579904dd6211a520321035526f7`](https://github.com/obra/superpowers/tree/22f0b463e7a5e579904dd6211a520321035526f7/skills) | `verification-before-completion`、`requesting-code-review`、`receiving-code-review`、`writing-plans`、`executing-plans` |
| `addyosmani/agent-skills` · MIT · [`e997ac5b9a74eab332d5e9793bb38a38c8cfdd74`](https://github.com/addyosmani/agent-skills/tree/e997ac5b9a74eab332d5e9793bb38a38c8cfdd74/skills) | `security-and-hardening`、`deprecation-and-migration`、`incremental-implementation` |

這些 SHA 的上游檔案清單已核對，實際選入的檔案與授權仍須逐檔審查。從專案官方來源以完整 commit SHA 取件，驗證解析結果，僅取清單內的 Skill、參考、範本和必要附件。將審查過的檔案納入 `apps/adapter/default-skills/<name>/`，一起提交各自的 `LICENSE`、`ATTRIBUTION.md`、需要的 `NOTICE` 或原始告示，以及記錄來源 commit、路徑、雜湊和本地改動的清單。打包與執行時直接用 repo 內版本。發行包清單與 `THIRD_PARTY_LICENSES` 一併核對。 [現有套件歸屬與目錄](../../apps/adapter/default-skills/NOTICE.md) · [現有發行驗證](../../scripts/release/determinism.test.mjs)

授權與相容性檢查依序處理以下事項。

1. 對每個固定 SHA 檢查子目錄和上層授權，核對原作者與轉載內容的出處。MIT 保留著作權與授權全文；Apache-2.0 保留授權全文和適用告示，改動檔加明顯標示。如某檔的授權、來源或重新發行權不明，先排除該檔並記錄缺口。 [frontend-design 的授權](https://github.com/anthropics/skills/blob/e4bb5d960d87126ff3b3a8af1a104b7db67560ba/skills/frontend-design/LICENSE.txt) · [planning-with-files 的授權](https://github.com/OthmanAdi/planning-with-files/blob/fcd8e8c6657043b540e92665af2dff56237aa221/LICENSE)
2. 清點文件、圖片、範本、腳本及第三方資源。移除私有服務資訊、帳密、個資與未獲授權的內容，對最後納入的檔案執行授權和秘密掃描。
3. 核對每個相對連結與跨 Skill 連結。把需要上游插件、代理名稱、Hook、shell 或外部工具的步驟改寫為 OEP 現有的等效流程，說明不可用的步驟。例如 `oh-my-opencode-slim` 先檢查插件是否存在，`planning-with-files` 用工作區內的 Markdown 範本與 OEP 的寫入規則；內建 Skill 的安裝本身只提供已審查的內容與資源。`codemap`、Superpowers 的評論／執行附件及 planning-with-files 內的腳本逐一確認 Windows 與能力邊界。未納入的可執行附件，刪除或改寫其呼叫說明。
4. 審查並記錄每個 Skill 和附件的 SPDX、原作者、pin、再散布告示與上游差異。公司內部 Skills 留在本次發行範圍之外。依已核定決策，`opencode`、`opencode-plugin-dev` 使用另外編寫的 OEP 版本，可共用公開說明索引。 [既有核定範圍](../DECISIONS.md#2026-11-29-public-skills-for-1018-owner-approved)

新版預設組在 `defaults.json` 使用 `since: 3` 與 `skills-v3` 記號。沿用交易式種入，僅在新組尚無記號時新增該組的項目。全新安裝依序套用第 1、2、3 組；1.0.17 升級僅套用缺少的新組。原本停用、改寫或移除的 Skill 依原狀保留；第 3 組第一次安裝後刪除的 Skill，之後重啟或升級也不會回來。啟用總數會超過目前的 20 項提示門檻，驗收需量測啟動與模型探索成本，並檢查能力頁在提示下仍可管理。日後若要遷移既有套件，需比對原始版本與內容，避免蓋掉擁有者編輯。 [預設 Skills 清單](../../apps/adapter/default-skills/defaults.json) · [現有種入行為](../../apps/adapter/src/runs/capability-library.ts)

### Hermes 除錯附件核對

本機 1.0.17 的 `apps/adapter/default-skills/hermes-systematic-debugging/` 只有 `SKILL.md` 和 `LICENSE`；說明已有追查根因的概念。比對上表 Superpowers pin，四項附件均未隨 OEP 發出。

| 上游附件 | 本機結果與發行補齊方式 |
| --- | --- |
| `root-cause-tracing.md` | 缺。加到 `references/`，從根因調查段連入。 |
| `defense-in-depth.md` | 缺。加到 `references/`，從修復與驗證段連入。 |
| `condition-based-waiting.md` | 缺。加到 `references/`，一併收錄並連至 `references/condition-based-waiting-example.ts.txt` 的唯讀範例。 |
| `find-polluter.sh` | 缺。保留原作者和授權，以 `references/find-polluter.sh.txt` 作為可讀原始碼附件。在 SKILL 說明 Windows 使用現有測試命令按順序隔離污染來源；需用原腳本時由擁有者在已有的相容 shell 手動檢視後執行。 |

新裝直接用含附件的 Hermes 套件。升級時只更新仍等同於 1.0.17 原廠內容的套件：比對是否為內建、舊位元組雜湊與擁有者修訂狀態，再更新檔案和導覽連結，沿用原有啟用狀態。已刪除、同名自裝、曾修訂或來源不明的版本，由擁有者從能力頁自行選擇是否匯入新版。 [本機 Hermes Skill](../../apps/adapter/default-skills/hermes-systematic-debugging/SKILL.md) · [上游附件](https://github.com/obra/superpowers/tree/22f0b463e7a5e579904dd6211a520321035526f7/skills/systematic-debugging)

## 5. 實作階段與驗收

以擁有者確認後的第一個日曆日為 D1。假設最多四位 AI agents 平行工作，一位整合者，並能預約 Windows 測試機與擁有者的實機驗收。預計 9–11 個日曆日。市集實機能否安裝外掛與 MCP 由服務端開放狀態決定，測試環境驗證完整流程，正式環境顯示實際可用性。

| 階段 | 日曆日 | 交付與相依 |
| --- | --- | --- |
| A · 確認介面和驗收情境 | D1（1 日） | 凍結請求 schema、原因碼、入口、套件既有同意步驟及驗收資料。 |
| B · 四條平行工作 | D2–D5（4 日） | B1 文件索引、引用和版本；B2 聊天待確認卡片及六個既有表單；B3 Doctor 狀態、深連結及回報包；B4 授權審查、Skills、Hermes 及升級保留。共用介面依 A。 |
| C · 整合及隔離測試 | D6–D7（2 日） | 合併 B，驗證核准邊界、重啟與失敗、Windows Web／桌面安裝及升級、文件與 Skills 可重建。 |
| D · 擁有者實機與發行 | D8–D9（2 日，D10–D11 預留） | 用合成資料驗收兩種 UI，確認外部幫手、MCP 重啟、備份與回退。用發行候選版乾跑，通過後才發行。 |

驗收包含以下測試。

- **文件與引用**　以中文與英文查設定、操作、FAQ、維護和安全規則，測離線、無結果、版本差異、過期連結、回退及重建一致性。驗證一般知識庫與專案仍使用目前的權限。
- **提交與核准**　以每個工具跑合法來源、錯誤格式、同名、來源改變、取消、過期、重啟、不同工作階段、同時點擊與重新整理。測有／無市集功能、取件授權、MCP 分段信任、跨工具重放、注入指示、模型嘗試呼叫核准、密鑰洩漏與審計事件。用 Windows Web 與 packaged desktop 驗證需要點擊原畫面。
- **Doctor 與匯出**　對表中每項造正常、無紀錄、逾時及失敗狀態；對 logs、URL、CLI 輸出、路徑、文件、事件注入測試識別字，核對 HTTP、模型、審計和 ZIP 都無敏感資料。用測試副本驗證重啟首回合、幫手原因、假 CLI pin、設定檔占用、市集憑證變更、升級斷點、回退、備份不足及看不到 Gateway 的純 UI 流程。驗證 Doctor 讀取與按連結不會發動網路工具、啟動程式或修改設定。
- **發行與回退**　跑 `npm run lint`、`npm run scan`、合約與瀏覽器測試、`test:e2e:mcp`、`test:plugins`、`test:e2e:external-helpers`、`test:e2e:web-edge`、`test:e2e:searxng`、`test:share-platform`、`test:backup`、`test:upgrade`、`test:e2e:desktop`、`test:release:bundled`、`test:release:determinism`、`test:compliance`。以 1.0.17 資料副本測卸下、停用、編輯、同名和重複啟動後的 Skills 狀態，以及 11 個 Doctor 入口和回報包。核對標準 ZIP、bundled ZIP 與桌面安裝包的文件、授權、歸屬和雜湊。

## 6. 請擁有者決定的項目

下列建議用於確認實作細節。個別操作仍一律由擁有者在原有介面核准。

| 決定 | 選項 | 建議 |
| --- | --- | --- |
| D1 · 發行文件怎麼查 | 內建知識庫、Skill 參考檔、專用搜尋工具 | `oep_docs_search`。版本跟著程式走，離線可查，也能直接引用章節。 |
| D2 · 聊天從哪裡進入既有操作 | 待確認卡片帶入現有表單，或只給現有表單連結 | 卡片帶入表單，保留原有提交與信任步驟。 |
| D3 · Doctor 何時重新測試 | 讀取最近結果並引導您按既有測試，或開啟 Doctor 時自動測 | 讀取最近結果。顯示時間及未知狀態，讓您在對應設定按測試。 |
| D4 · 外部幫手命令在哪裡顯示 | 有實際路徑與雜湊的本機卡片，或聊天只顯示命令範本 | 本機卡片提供可複製命令，聊天可說明用法並導向卡片。 |
| D5 · 問題回報包粒度 | 預覽後下載去識別化分類摘要，或由您勾選更多原始資料 | 採用去識別化分類摘要，支援縮小區塊範圍與本機維護入口。 |
| D6 · Skills 同名與 Hermes 附件 | 固定來源前綴並更新未修改的內建 Hermes，或只在實際衝突時改名且 Hermes 新裝才補 | 固定 `slim-simplify` 並補到未修改的 Hermes。在 `since: 3` 一次引入 21 項，其餘由各自既有狀態決定。 |

## Technical appendix (English)

### A. Documentation source and tool registration

Build an immutable UTF-8 corpus from an explicit list of guide paths and section keys. Write it and its deterministic lexical index into the release manifest with the release version, source commit, locale and SHA-256 for each section. Use stable section IDs independent of translated headings, index normalized English tokens and Traditional Chinese character bigrams, and add localized Settings terms from a reviewed alias list. Prefer the requested locale with a fallback to the source locale. `oep_docs_search({ query: string[1..500], locale?: "zh-TW" | "en", limit?: integer[1..8] = 5 })` returns `release`, `corpusCommit`, and ranked `{ docId, sectionId, title, heading, excerpt, locale, href }` records or an explicit `no_match` / `docs_unavailable` result. Link to the bundled read-only viewer by `docId`, `sectionId` and `release`. An old citation shows its original version and offers the current section if the original release is unavailable. The answer must cite returned sections and distinguish documented behavior from host observations. Versioned docs have no dependency on the mutable knowledge vault, ingest queue, remote search or embedding service. The bundled viewer and FAQ remain available from Settings with no model.

Register self-service tools on the existing loopback broker using current-turn tickets, server-derived identity and eligibility checks. Grant search to the main agent. Restrict prepares and Doctor to the owner-paired main chat in Web and desktop. Leave Telegram, projects, delegated runs, plugins, schedulers, external helpers and custom MCP servers outside this grant. Bundle an OEP-authored `oep-doctor` Skill for Main alongside the product docs. The Skill identifies symptoms and asks the model to report the observation, timestamp, actionable next step and approved Settings target. Tool grants are enforced by the broker regardless of which Skills are enabled. [Existing ticketed broker](../../apps/adapter/src/opencode/broker-mcp.ts) · [Owner pairing](../../apps/adapter/src/http/auth.ts)

### B. Prepare tool contracts

The following are closed JSON object schemas in structural notation. `?` means optional. Every other field is required. All lengths apply after whitespace normalization where applicable. `FolderRef` and `FileRef` are opaque OEP handles (1–128 characters), minted by the owner's picker or explicit attachment flow for this conversation, kind-bound and expiring. `ProjectGitUrl` uses the existing project repository validator (max 2,048 characters). `KnowledgeGitUrl` uses the existing subscriber validator (credential-free HTTPS, max 2,048). `HttpsUrl` is an absolute HTTPS URL (max 2,048) with no userinfo, query or fragment. Private or authenticated downloads use existing supported trust flows or an owner-provided local file. Existing format-specific size and validation limits apply.

```text
LocalFile     = { type: "local", file: FileRef }
SkillFolder   = { type: "folder", folder: FolderRef }
Download      = { type: "download", url: HttpsUrl }
Market        = { type: "marketplace", namespace: slug, name: slug, version: exactVersion }
GitKnowledge  = { type: "git", url: KnowledgeGitUrl }
              | { type: "git-folder", folder: FolderRef }
McpEndpoint   = { type: "remote", url: HttpsUrl }
ProjectTarget = { type: "new" }
              | { type: "existing", folder: FolderRef }
              | { type: "git", url: ProjectGitUrl, folder?: FolderRef }

oep_prepare_project           { name: string[1..80], target?: ProjectTarget = {type:"new"} }
oep_prepare_skill_install     { source: LocalFile | SkillFolder | Download | Market }
oep_prepare_plugin_install    { source: LocalFile | Download | Market }
oep_prepare_workflow_install  { source: LocalFile | Download | Market }
oep_prepare_knowledge_install { source: LocalFile | Download | GitKnowledge | Market }
oep_prepare_mcp_install       { source: LocalFile | Download | McpEndpoint | Market }
```

`slug` and `exactVersion` use the existing Marketplace identity constraints (`namespace/name@version`). The model receives a catalog reference from the owner or an authorized product surface. If it has only a display name, send the owner to the existing catalog to identify the item. Bind the reference to the same Marketplace connection and the catalog's approved digest. A `Download` for MCP denotes a descriptor to import. `McpEndpoint` denotes the server to configure and uses the existing remote MCP editor and endpoint policy before any connection. Local MCP configuration is subject to the same import review even if the attachment describes many servers. Present each server separately to the owner through the existing editor. Credential values, raw executable arguments, absolute local paths, approval booleans, trust flags and assistant grants are outside all model schemas. An SSH login component is limited to the existing Git syntax and removed from diagnostic and audit views. [Git URL rules](../../apps/adapter/src/runs/project-repository.ts) · [Knowledge Git handler](../../apps/adapter/src/http/knowledge-git.ts)

Success from a prepare is `{ state: "review_required", requestId, action, sourceType, reviewTarget, expiresAt }`. It means the request is ready to review. The opaque ID only identifies a request. Browser session, CSRF and consent capabilities are issued only to the paired owner UI. `reviewTarget` is an allowlisted UI route key. Show a separate adapter-authored result after the existing handler reports its outcome. The model can read a sanitized request-state update and must report success only after the adapter marks it applied. Where further approval is needed, return the narrower result such as `workflow_imported_pending_approval` or `mcp_saved_disabled`.

#### Review lifecycle and invariants

1. **Prepare.** Validate schema and current grant, check picker handles or cached Marketplace metadata, preview the project plan, and stage a short-lived request. Only bounded, non-executing validation of owner-selected local data is permitted in this step. No download, Marketplace selection, Git operation, tool test or product change occurs here. Add the request to the current conversation UI and existing owner attention surface. Store private staging details separately from audit rows. Expire outstanding requests after 15 minutes, on browser unpairing or on service restart. Remove rejected, expired and consumed staged data, including leftovers on the next startup.
2. **Review.** Opening the card uses the paired UI. When retrieval is required, the owner authorizes one fetch from the displayed source. For HTTPS files use the governed download service with bounded bytes/time, HTTPS certificate validation, blocked service/local/private addresses, and redirect checks at every hop; any new origin requires a fresh owner decision. Reject unsafe archive structure, links and executable registration through package ingestion. Marketplace first displays the asset and exact version. Where the platform requires device selection before download, disclose the remote change and get the initial owner click before selecting, using the existing Marketplace flow. Apply the existing certificate trust policy. On cancellation/failure release staged bytes and compensate any temporary selection that this request alone created when the server permits. Preserve a pre-existing selection and report an unresolved remote selection for review. For Git and direct MCP endpoints, open the existing UI without contacting the endpoint until the owner uses its approved action.
3. **Apply.** Only the paired owner UI submits the existing action protected by existing owner auth and CSRF. Add a server-issued, one-time continuation bound to the paired browser, owner, conversation, action, item identity, staged digest or canonical destination, and policy revision. This supplements existing consent and binds the specific chat request. Reject expiry, replay or mismatches. Use the existing validator and operation service for that UI. Revalidate picker identity, protected roots, installed version, permissions and digest at apply. Keep local and downloaded artifact review bound to the exact validated snapshot and reject changed live destinations before file creation. Recheck URL and endpoint policy through the existing handler. Recompute project suffixes only as a fresh preview after a collision. Keep review screens and controls out of the model's tool surface. Prohibit automated interaction with the paired owner UI through model web, browser, file, workflow or MCP tooling. System-generated UI events from those surfaces cannot submit consent.
4. **Finish.** Atomically claim each approved request before executing. Deduplicate double-clicks and enforce existing target conflict and version rules. Capture terminal outcome and the existing install/run receipt. Local commit and audit outcome share a transaction where possible. If a process or remote operation spans the transaction and OEP loses its result, reconcile against existing receipts and installed state; if still unclear show `outcome_unknown` and require owner review before another attempt. Leave completed receipts available after restart. A new source, digest, destination or permission change starts a fresh review. Workflow import and runtime approval remain distinct, and MCP test, save, local trust, grant and restart remain distinct. [Workflow import and approval](../../apps/adapter/src/http/capabilities.ts) · [Marketplace install handlers](../../apps/adapter/src/http/share-platform.ts)

#### Errors and audit

Use existing localized domain errors where available. New errors use a finite code and fixed message key, with a safe Settings target or a review-card action. Model-facing and audit records omit free-form error detail from packages, servers and CLIs.

| Code | Owner-facing zh-TW message |
| --- | --- |
| `invalid_input` / `unsupported_source` | 「無法辨識這個來源或格式，請重新選擇。」 |
| `local_reference_required` / `source_gone` | 「請在 OEP 選擇來源檔案或資料夾，再查看確認畫面。」 |
| `owner_ui_required` / `consent_required` | 「請在已配對的 OEP 畫面完成確認。」 |
| `source_offline` / `source_trust_failed` | 「無法安全取得來源，請檢查連線與來源憑證。」 |
| `marketplace_unavailable` / `marketplace_item_missing` | 「目前市集無法提供這個項目。請確認登入、可見範圍與版本。」 |
| `item_too_large` / `digest_mismatch` | 「檔案太大，或內容與確認時不同。請重新取得並確認來源。」 |
| `conflict` / `target_changed` | 「目標或版本已變更，請查看最新預覽。」 |
| `request_expired` / `owner_cancelled` | 「這次請求已到期或取消。需要時可重新提出。」 |
| `outcome_unknown` | 「OEP 無法確認作業是否完成。請先查看現有項目與作業紀錄。」 |

Record `prepared`, `review_opened`, `fetch_authorized`, `source_verified`, `owner_approved`, `owner_declined`, `expired`, and `applied` / `failed` / `outcome_unknown` through the existing local audit infrastructure. Include schema version, time, request/receipt correlation, origin class (`owner-chat` and human UI or agent prepare), action, source type, health/failure code, and the relevant permissions/consent declared as enums. Keep a package digest in the existing local integrity receipt. Where identity is needed for correlation, use an internal opaque ID or keyed alias. Persist no paths, full source URLs, prompt text, contents, credentials, pairing data or continuation tokens in the audit. Keep terminal history subject to existing local retention. The problem bundle excludes persistent audit identifiers and raw audit tables.

### C. Redacted Doctor interfaces and diagnostics capture

Use one projection per area for both the owner Settings panel and the self-service broker. Proposed adapter route `GET /api/doctor/v1/status?area=<area>` uses existing paired-owner auth. Broker tool `oep_doctor_status({ area, itemRef? })` calls the same projection. `area` is one of `gateway`, `search`, `web-reading`, `settings`, `helpers`, `marketplace`, `plugins`, `mcp`, `maintenance`, `backups`, `versions`. Optional `itemRef` is a previously returned opaque ID for a single helper, plugin or MCP entry in that session, with closed validation. Query errors are `unknown_area` or `unknown_item`, and a missing observation is `status: "unknown"`. Return `{ schemaVersion: 1, area, status, observedAt, freshness, reasonCodes, values, settingsTarget }`. `status` is `ok | degraded | unavailable | unknown`, `freshness` is `current | stale | absent`, and `values` has an area-specific typed allowlist following Section 3. Counts and booleans are bounded and textual values are enums or approved product version fields. Dates are UTC, with minute precision in exports and support event timelines expressed relative to export time. No cross-owner or persistent host identity is required. Missing, stale or unparsable data stays distinguishable from a known failure.

Use observers from the existing Gateway/status and search test paths, dedicated Edge launcher, WebStore settings, Windows helper adapter, share connection/certificate handler, plugin registry and mailbox, MCP configuration and test path, release metadata, and maintenance readers. Store only the redacted result and timestamp when an existing operation completes. A status read uses cached observations or bounded passive metadata checks. It cannot run Gateway inference, search the web, start Edge or SearXNG, run vendor CLIs, probe MCP, enroll certificates, dispatch mailbox events, test or restore backups, or write settings. Read known installation roots and file basenames only, with no reparse traversal and size/deadline caps. Bucket space, preserve `unknown` for inaccessible/custom backup destinations and distinguish “manifest found” from “verified by maintenance”. Run event collection records state transitions only. The first-turn correlation uses adapter generation and the first legitimate owner main-chat turn, including broker readiness, OpenCode readiness, Gateway attempted flag, MCP phase and classified failure. It never uses an MCP tool call as a synthetic first turn. `#doctor=<target>` takes only enumerated destinations and focuses the matching element through the same UI navigation pattern as existing attention links. [Attention links](../../apps/web/src/attention.js) · [Dedicated Edge](../../apps/launcher/src/web-edge.ts) · [Marketplace trust status](../../apps/adapter/src/share-platform/connection.ts)

`oep_doctor_prepare_helper_command({ provider })` accepts `codex_cli | claude_code | cursor_agent | gemini_cli` and returns a Settings target plus a redacted state (`choose_source`, `ready_in_settings`, `missing_source`, `pin_unavailable`). It prepares a local view only. If the owner requests concrete pins, the local owner view reads the exact files chosen in the picker. Bind metadata and SHA-256 to the same verified file handle; refuse moved/changed files, unknown versions or source types, reparse paths and shims. Obtain Codex/Claude release versions from validated PE product metadata or a verified matching distribution record. If unavailable, instruct the owner to obtain `--version` from their verified local CLI and explicitly confirm the exact version in the form before pairing it with the computed hash. The read-only path does not execute the CLI or a shell. Read the Cursor build from the original local release ZIP and verified release metadata, with a checked version of the installed CLI as corroboration when available. A shim or unpacked folder cannot supply the ZIP hash. For Gemini parse the original npm tarball's bounded `package/package.json`, require `@google/gemini-cli`, hash the tarball and check the chosen x64 `node.exe` version resource and hash. If metadata is ambiguous, request the original official package. Hashes establish byte identity after provenance checks. The setup script verifies the pins again when the owner runs it.

Render these exact argument sets in the owner-only view, one PowerShell command per chosen provider. The generated preamble assigns fully resolved, single-quoted PowerShell literals to the variables below (doubling embedded single quotes). Validate absolute paths and reject control characters. `$oepSetupScript` comes from the current verified release, and `$oepDataRoot` from the live owner instance. The variables below are schematic and the generated command is copyable as-is. No admin execution, download or pin substitution is initiated from the chat.

```powershell
& $oepSetupScript -DataRoot $oepDataRoot -CodexExe $codexExe -CodexVersion $codexVersion -CodexSha256 $codexSha256
& $oepSetupScript -DataRoot $oepDataRoot -ClaudeExe $claudeExe -ClaudeVersion $claudeVersion -ClaudeSha256 $claudeSha256
& $oepSetupScript -DataRoot $oepDataRoot -CursorPackage $cursorZip -CursorVersion $cursorVersion -CursorSha256 $cursorSha256
& $oepSetupScript -DataRoot $oepDataRoot -GeminiPackage $geminiTgz -GeminiVersion $geminiVersion -GeminiSha256 $geminiSha256 -GeminiNodeExe $geminiNode -GeminiNodeSha256 $geminiNodeSha256
```

`$oepSetupScript` resolves to the installed `scripts/windows/Setup-OEPExternalHelper.ps1`. Each digest is lowercase hex, sourced from `Get-FileHash -Algorithm SHA256 -LiteralPath` or a same-handle equivalent. The privileged repair step is the owner's copy-and-run operation in 64-bit Windows PowerShell. The concrete path, command and digest are excluded from tool results, replies, audit and support exports. [Setup script](../../scripts/windows/Setup-OEPExternalHelper.ps1)

The owner UI produces the problem report bundle from the same projection in one snapshot. Preview and downloaded contents must match. Limit to 200 events and 1 MiB uncompressed, close the schema and run a final sensitive data guard before download; on failure cancel the export with a reason code. Replace any permitted per-item aliases with bundle-local aliases. The offline maintenance entry point uses the same schema and parser for its smaller set of available observations. Keep archive names fixed and log only selected sections and export outcome. No API uploads the archive.

### D. Bundled defaults and release acceptance

Treat the five listed SHAs as verified tree candidates. For each release pin, verify the checkout/commit, allowed paths and licenses, then diff the exact vendored digest against a reviewed manifest. Derive third-party notices from that manifest and run builds offline from those bytes. Mark new Skills with `since: 3`, add v3 to the explicit `CapabilityLibrary.seed()` versions, and keep the existing transactional marker and `INSERT OR IGNORE`. The default is enabled for Main only on first insert. Use a separate transactional once-only marker for the Hermes asset refresh. Apply a compare-and-set against the known original serialized file contents (or a canonical file digest plus the original metadata), verify no owner revision ever superseded that copy, and preserve grants. Seed the new Hermes contents on clean installs and leave missing or edited rows untouched on upgrades. Validate every referenced asset against the actual OEP resource loader, which currently permits text extensions such as `.md` and `.txt`.

Acceptance fixtures cover first install, legacy 1.0.17 data, rollback and retries. Critical assertions are intact owner removals and edits, clear false/unknown health states, redacted diagnostics under hostile input, no mutation from a prepare or diagnostic read, and a product receipt after each successful owner-authorized action. [Existing default implementation](../../apps/adapter/src/runs/capability-library.ts) · [Release build](../../scripts/release/build-release.mjs)
