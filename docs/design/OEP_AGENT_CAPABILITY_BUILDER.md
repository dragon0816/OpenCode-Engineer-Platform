# OEP 內建智能體自建能力（Capability Builder）設計與差距分析

- 狀態：**提議中（proposed）**，等擁有者決定第 7 節的事項後才派工。
- 日期：2026-11-29。基準：本機 `main` `4df82c0`（OEP 1.0.17）。
- 範圍：只有設計，不改產品程式。技術細節見文末 [English technical appendix](#appendix-a-technical-design-english)。
- 相關文件：[DECISIONS](../DECISIONS.md)、[TASKS](../TASKS.md)、[外掛開發能力評估](../reviews/PLUGIN_SDK_ASSESSMENT.md)、[能力頁 AEP 對照](CAPABILITIES_AEP_UX_MAPPING.md)、[外部幫手設計](PHASE3I_EXTERNAL_CODERS_DESIGN.md)、[知識外掛設計](PHASE3G_KNOWLEDGE_PLUGIN_DESIGN.md)、[專案資料夾](ASSISTANT_PROJECT_FOLDER.md)。

## 0. 先講結論

- **目標：** 讓 OEP 自己的智能體（OpenCode 加公司 Gateway 模型，不是外部幫手）能替使用者做出新的 Workflow、Skill、外掛和 MCP 工具。做出來的東西要先測試，再交給擁有者核准安裝。
- **今天做不到的主要原因不是模型能力，而是刻意關掉的權限。** OEP 把 OpenCode 內建的終端機、編輯、網路工具全部拒絕（[permissions.ts](../../apps/adapter/src/opencode/permissions.ts) 第一條規則是 `* deny`）。智能體只能用 OEP 自己的十幾個工具（讀寫輸出檔、產生 Excel、知識庫、網頁讀取、執行已核准的 Workflow 等）。它不能跑程式、不能裝套件、不能碰 Outlook、終端機或儀器，也不能自己建立或送審 Workflow。
- **OEP 已經有大部分「安全底座」：** Windows 隔離容器（AppContainer）裡的 Python 工作程序、Workflow 的草稿 → 試跑 → 核准流程、Skill 版本審核、外掛安裝同意、受信任的本機 MCP（簽章與雜湊固定）、瀏覽器送出前的一次性確認碼。缺的是把這些接成「智能體可以自己用的開發工具」，再加上 Office、裝置兩類需要擁有者授權的主機能力。
- **建議做法：** 分成兩層。(a) **隔離開發環境**：智能體寫的程式一律先在隔離容器裡跑，沒有網路，只看得到專案副本和測試資料。(b) **主機能力層**：Outlook、Excel、Word、終端機、儀器這些必須在擁有者帳號下執行的動作，只能透過 OEP 自己寫好、輸入受檢查的固定功能去做，而且每一項都要擁有者明確授權。智能體寫的程式本身不直接拿到這些權限。
- **建議順序：** 1.0.18 先做「智能體自己建 Workflow 和 Skill」與「隔離 Python 加資料分析套件」（log 處理最快見效），1.0.19 做 Office、OCR、內網網頁與終端機，1.0.20 做儀器裝置，1.0.21 做外掛建造。多個 AI 開發者並行時，總計約 5–7 週（日曆天），另需擁有者實機驗收時間。

## 1. 名詞

- **內建智能體：** OEP 內的 OpenCode 智能體，使用公司 Gateway 模型。本文的主角。
- **外部幫手：** Codex、Claude Code、Cursor、Gemini CLI，在另一個隔離帳號裡執行。本設計不依賴它們。
- **隔離容器（AppContainer）：** Windows 內建的沙盒。程式在裡面讀不到使用者資料夾，也沒有網路，除非另外給權限。OEP 的外掛 Python 工作程序已經用它（[plugin-job.ps1](../../scripts/windows/plugin-job.ps1)）。
- **能力（Capability）：** Workflow 的一個步驟能呼叫的固定功能，例如「寫檔」、「呼叫模型」、「跑 Python」。清單在 [workflow-definition.ts](../../apps/adapter/src/runs/workflow-definition.ts)。
- **授權（Grant）：** 擁有者在設定頁明確同意的一項主機資源，例如「可以連這台儀器的這個連接埠，只能查詢」。
- **試跑（Preview）：** Workflow 用測試值跑一遍，寫入動作只列出計畫不真的寫。OEP 已有。
- **證明包（Proof）：** 智能體送審時附上的測試證據：用了哪些測試資料、模擬器紀錄、輸出檔雜湊、靜態檢查結果、需要的套件與授權。

## 2. 現況：四個領域各能做什麼、缺什麼、為什麼

每個缺口標上原因類型：**〔安全限制〕** 刻意關閉、**〔缺工具〕** 沒有對應的智能體工具、**〔缺執行環境〕** 沒有可以跑的地方、**〔缺 Skill〕** 沒有教智能體怎麼做。

### 2.0 共通：智能體能不能「做出」新能力

已能做：

- Workflow 有完整的草稿 → 試跑 → 核准 → 安裝流程，畫面在「能力」頁（[workflow-service.ts](../../apps/adapter/src/runs/workflow-service.ts) 的 `draft`／`needs-approval`／`installed` 狀態，新訊息徽章已計入待核准草稿）。
- 擁有者可上傳 SOP，由模型產生 Workflow 草稿（[workflow-authoring.ts](../../apps/adapter/src/runs/workflow-authoring.ts)），或在「進階」手寫 JSON，也可請模型提出修改建議。
- Skill 有草稿 → 檢查 → 安裝 → 上一版的版本流程（[capability-library.ts](../../apps/adapter/src/runs/capability-library.ts) 的 `skill_revisions`）。
- 預設 Skill `oep-skill-creator` 教智能體怎麼寫 Skill；`skills/oep-plugin-developer` 教外部 AI 怎麼寫外掛。

缺口：

- 智能體沒有「建立草稿、檢查、送審、試跑、查狀態」的工具。它只有 `oep_workflow_run`（執行已核准的 Workflow）。寫好的 Skill 只能貼在對話裡，由擁有者手動匯入。〔缺工具〕TASKS 的 C7／C8（Skill 草稿表與「只提案」工具）也還沒做。
- 由 SOP 產生的草稿刻意排除「跑 Python」和「程式修改」步驟，修改建議也不准加入程式步驟（`workflow-authoring.ts` 過濾 `targets.python`／`targets.coding`）。〔安全限制〕這個限制是對的：模型寫的程式不應在沒有人看過的情況下進入可安裝的定義。新設計改成「程式可以進草稿，但必須附證明包，並由擁有者在審核頁看過程式碼」。
- AEP 的外部撰寫流程（目錄 → 格式 → 檢查 → 送審 → 用測試值試跑 → 請擁有者安裝）在 OEP 只移植了 SOP 轉草稿的部分，沒有給智能體用的版本。〔缺工具〕

### 2.1 網頁、終端機、Outlook、Excel、Word、OCR 的 Workflow

已能做：

- **網頁：** `oep_browser` 與 `oep_web_test` 讓智能體在 OEP 專用 Edge 操作與測試**公開**網頁，送出資料前需要擁有者在對話打一次性確認碼（[browser-tools.ts](../../apps/adapter/src/opencode/browser-tools.ts)）。`oep/browser-operate@1.0.0` 能以來源白名單操作內網網站並讀表格（[browser-operate.ts](../../apps/adapter/src/runs/browser-operate.ts)），但**只限內建的公司 Workflow 使用**（[company-workflows.ts](../../apps/adapter/src/runs/company-workflows.ts) 註解：Only fixed company definitions may drive the browser）。
- **Outlook：** 公司週報 Workflow 已能用 COM 存成 Outlook **草稿**（不寄出），寫在固定的 [company-workflows-office.ps1](../../scripts/windows/company-workflows-office.ps1)。
- **Excel：** `oep_workbook_write` 產生 .xlsx（最多 4 個工作表、每格 512 字，[workbook.ts](../../apps/adapter/src/runs/workbook.ts)）。公司 Workflow 另以 COM 寫入既有活頁簿。
- **Word：** NCC 改善計畫 Workflow 會產生 .docx（固定程式）。
- **OCR：** Windows 內建 OCR 加 Gateway 圖片模型（先探測模型是否支援）已用於 BI 掃描文件、名片與 SOP 轉草稿（[windows-ocr.ts](../../apps/adapter/src/bi/windows-ocr.ts)、[ocr-vision.ts](../../apps/adapter/src/opencode/ocr-vision.ts)、[business-card-read.ts](../../apps/adapter/src/runs/business-card-read.ts)）。名片辨識已是可用的 Workflow。

缺口：

- 新產生的 Workflow 不能操作內網網頁。〔安全限制〕瀏覽器操作能力只開放給審過的固定定義，智能體的瀏覽工具也只能連公開網址（[web-read.ts](../../apps/adapter/src/opencode/web-read.ts) 擋私有位址與內網名稱）。
- 沒有通用的 Outlook、Excel、Word 能力可以放進 Workflow。〔缺工具〕COM 程式全寫死在公司 Workflow 裡。
- 沒有終端機。〔安全限制〕OpenCode 的 bash 工具被拒絕，因為 OpenCode 執行環境以擁有者身分跑，開了等於讓模型以擁有者權限執行任意指令。
- OCR 只是 BI 和名片的內部功能，Workflow 和智能體不能直接叫用「把這張圖或 PDF 轉成文字或欄位」。〔缺工具〕問卷擷取（找出欄位值、標示信心、不確定時請人確認）沒有現成能力。〔缺工具〕〔缺 Skill〕
- Hermes 的 xlsx、docx Skill 教的是用 Python 的 openpyxl、python-docx，但內建智能體沒有地方跑 Python，所以這些 Skill 對它只是文字說明。〔缺執行環境〕

### 2.2 儀器與裝置控制（TCP/IP、UART、ADB、廠商 DLL）

已能做：

- **受信任的本機 MCP：** 擁有者可信任一個本機 MCP 執行檔，OEP 記住簽章者與 SHA-256，檔案一變就停用（DECISIONS 2026-11-23「擁有者信任的本機 MCP」）。這類程序以擁有者身分在 Windows Job 裡跑，有正常網路。R&S MXO 的 MCP 已透過 stdio 實測成功。這是今天唯一能碰到儀器的路。
- 自訂 MCP 的憑證只經環境變數注入、輸出會遮蔽憑證值（[custom-mcp-stdio.mjs](../../scripts/windows/custom-mcp-stdio.mjs)）。

缺口：

- 智能體不能寫、測試或安裝驅動程式。〔缺工具〕〔缺執行環境〕它沒有 Python，也沒有模擬器可測。
- 隔離容器沒有網路、讀不到序列埠與 USB，所以隔離 Python 不能直接碰儀器。〔安全限制〕這是正確的預設，需要新的「代為連線」機制，而不是打開容器。
- 沒有 TCP 主機與連接埠白名單、COM 埠、ADB 序號、DLL 路徑這類授權清單，也沒有「只查詢／可寫入」的區分、逾時和緊急停止。〔缺工具〕
- Workflow 不能呼叫 MCP 工具，只能用固定能力清單。〔缺工具〕所以就算有儀器 MCP，也不能排進可重複執行的 Workflow。
- 打包好的 Python 只有標準程式庫與少數套件（openpyxl、pypdf、pypdfium2 等，見 [tests/oracles/requirements.txt](../../tests/oracles/requirements.txt)），沒有 pyvisa、pyserial、pythonnet。〔缺執行環境〕
- 沒有教智能體寫驅動程式的 Skill（SCPI 基本規則、查詢與寫入的分辨、安全狀態、先模擬再上機）。〔缺 Skill〕

### 2.3 Log 與測試結果處理（txt、CSV、JSON）

已能做：

- 附件支援 LOG、CSV、TSV、JSON、XML 等工程文字檔（DECISIONS 2026-11-23「工程文字附件」），智能體可用 `oep_file_read` 讀，再用模型整理，結果用 `oep_file_write` 或 `oep_workbook_write` 輸出。
- 內建的 `coding/run-python@1.0.0` Workflow 能在隔離容器跑一段 Python（[workflow-python.ts](../../apps/adapter/src/runs/workflow-python.ts)、[run_python.py](../../workers/workflows/run_python.py)）。

缺口：

- 靠模型「讀完再整理」只適合小檔。大 log 會超過上下文，數字也容易算錯。〔缺執行環境〕
- `run-python` 的限制太緊：35 秒、只有標準程式庫（`dependencies: []`）、輸入最多 64 個檔共 4 MB、輸出最多 8 個檔共 64 KB，而且智能體不能在對話中直接用，只能由擁有者執行 Workflow。〔缺執行環境〕〔缺工具〕
- 沒有 pandas 等分析套件。〔缺執行環境〕
- 沒有 log 分析 Skill（找格式、抽欄位、判定通過與失敗、輸出報表、寫成可重跑的 Workflow）。〔缺 Skill〕

### 2.4 OEP 外掛開發

已能做：

- 外掛格式、Hello 範本、`npm run plugin:validate` 與 `plugin:pack`、開發指南和 `oep-plugin-developer` Skill 都有（[外掛開發能力評估](../reviews/PLUGIN_SDK_ASSESSMENT.md)）。
- 外掛 Python 工作程序在隔離容器執行，安裝時顯示權限並要擁有者同意，檔案指紋變了就停用。

缺口：

- 內建智能體不能跑 Node 或 Python，所以不能驗證或打包外掛，只能寫出檔案內容。〔缺執行環境〕
- `oep-plugin-developer` 不是內建智能體的預設 Skill，寫法也是給有終端機的開發工具用。〔缺 Skill〕
- 外掛內的 Skill 和 Workflow 只做格式檢查，安裝後不會啟用；通用 RPC 還沒有版本化；`bi.*` 是 BI 專用（評估報告的 High／Medium 缺口）。〔缺工具〕BI 外掛自給化的主機 API 設計在未整合的分支 `t3/plugin-self-contained-foundation`。
- 外掛不能宣告給智能體用的工具。〔缺工具〕

## 3. 目標架構

### 3.1 製作流程：草稿 → 靜態檢查 → 隔離試跑 → 擁有者審核 → 安裝

照 AEP 的外部撰寫流程，接上 OEP 已有的草稿與核准畫面。每一步都有對應的智能體工具（名稱見附錄 A.2）。

1. **了解需求。** 智能體先讀能力目錄和格式說明，不清楚就問。它可以要求擁有者提供測試檔（或自己產生合成資料）。
2. **寫草稿。** 寫 Workflow 定義、Skill 資料夾、Python 程式、驅動程式、外掛原始碼或 MCP 伺服器。草稿放在「建造區」，不影響已安裝的東西。
3. **靜態檢查。** OEP 檢查格式（沿用 `checkWorkflow`、Skill 解析、外掛套件驗證）、程式碼（語法、禁止的模組與呼叫、硬編碼密鑰、檔案大小）、套件（是否在允許清單、雜湊、授權條款）以及需要的授權。檢查失敗就回到第 2 步。
4. **隔離試跑。** 用合成資料、擁有者指定的測試檔、錄好的 log 或模擬器跑。程式在隔離容器裡執行；寫入動作只產生計畫；儀器呼叫導向模擬器。結果存進證明包。
5. **送審。** 草稿加證明包出現在「能力」頁的待審項目，也進新訊息徽章。審核頁顯示：做什麼、程式碼差異、用了哪些套件、要求哪些授權、測試結果、還沒測到的部分。
6. **擁有者核准或退回。** 只有擁有者在本機畫面按下核准才安裝。核准綁定這一版的雜湊，之後任何修改都要重新試跑與核准（OEP 現在的 Workflow 已是這樣）。需要授權的，擁有者在同一頁逐項勾選或拒絕。
7. **安裝後第一次實跑。** 對外有影響的動作（寫入 Excel、存 Outlook 草稿、對儀器下指令）仍照原本規則在執行時再確認一次。

智能體**永遠不能**自己核准、自己安裝、自己給授權，也不能修改授權或核准紀錄。交辦、排程、Telegram 和外掛事件觸發的回合都不能核准。這沿用 OEP 現有原則（DECISIONS 2026-11-29 OEP Doctor：所有變更都走擁有者既有的同意畫面）。

建議與同時進行的 OEP Doctor 設計（分支 `t3/design-oep-doctor-self-service`）共用「從對話操作 OEP，但每個變更都走同意畫面」的工具層，避免兩套提案機制。

### 3.2 執行分層

**第 0 層：現有工具。** 讀檔、寫輸出、Excel、知識庫、公開網頁。不變。

**第 1 層：隔離開發環境（新，預設）。**

- 每個專案（或沒有專案時的每個智能體）一個 Python 環境：共用 OEP 內附的 Python 3.12，加上這個專案自己的套件資料夾。
- 在隔離容器裡執行，沿用外掛工作程序的機制：沒有網路、讀不到使用者資料夾、Windows Job 限制記憶體與時間、結束時清掉。
- 看得到的檔案只有：專案資料夾的副本（或選取的附件與資料夾副本）、測試資料、輸出資料夾。改了專案檔案就變成「變更提案」，由擁有者在右側面板審核後套用（沿用專案資料夾的審核與還原機制）。
- 時間與大小上限比現在的 `run-python` 寬，由擁有者在設定調整（建議預設單次 10 分鐘、輸出 50 MB）。
- 需要連到外部時，不是打開容器的網路，而是透過 OEP 代為連線（見第 2 層的裝置代理）。

**第 2 層：主機能力層（新，需授權）。** 這些動作必須在擁有者帳號下執行，隔離容器做不到：

- **Office：** Outlook、Excel、Word 的 COM 自動化只能在擁有者登入的桌面工作階段執行。
- **裝置：** 序列埠、USB 儀器、VISA 驅動、廠商 DLL 需要擁有者帳號與驅動程式。
- **終端機（擁有者帳號模式）：** 少數需要在真實環境跑的指令。

第 2 層的原則：

1. **智能體寫的程式不直接拿到主機權限。** 主機動作由 OEP 自己寫好、輸入受型別檢查的固定功能執行（例如「把這些欄位存成 Outlook 草稿」），智能體的程式只能「請求」這些功能。
2. **能代理的就代理。** TCP 連線、ADB 指令由 OEP 主程序代為執行並檢查白名單，隔離程式碰不到真正的網路。這是真正的強制邊界。
3. **不能代理的（廠商 DLL、VISA、部分序列埠驅動）放進「驅動主機」程序。** 它以擁有者身分執行，所以邊界來自「擁有者審過這份程式碼，而且檔案雜湊固定」，加上 Job 限制、逾時與緊急停止。OEP 另外包一層守衛（攔截不在白名單的連線與 DLL 載入）做為第二道防線，但文件和畫面會清楚說明它不是沙盒。
4. 每項授權在設定頁可查、可撤銷、可設到期日，並寫入稽核紀錄。

**外部幫手** 仍是另一條路：擁有者可以把大型程式工作交給它們，但機密資料一律不送（沿用現有分級規則），也不是本設計的前提。

### 3.3 新工具與安全模型

以下每一項都列出「是什麼」和「怎麼防」。工具的參數草案在附錄 A.3。

**(1) 專案範圍的 Python 執行（`oep_python`，第 1 層）**

- 智能體在對話中直接跑 Python，處理附件、專案副本或測試資料，輸出檔進對話的輸出區，改專案檔則變成變更提案。
- 同一套執行器也是 Workflow 的 `coding/run-python@1.1.0` 步驟。Workflow 裡的程式碼必須是固定內容（現行規則），審核時擁有者看得到。
- 安全：隔離容器、無網路、只有專案副本、時間與大小上限、輸出檔數量上限、不准建立連結檔。機密資料可以進隔離容器（因為它出不去），但輸出沿用最嚴格的分級。

**(2) 套件安裝（第 1 層的一部分）**

- 預設只用 OEP 內附的「資料分析套件組」（建議：pandas、numpy、python-docx、charset-normalizer、pyserial、pyvisa、pyvisa-py；授權均為 BSD 或 MIT，最後清單以授權檢查為準）。
- 其他套件依擁有者決定（第 7 節 D2）三選一：只接受擁有者匯入的 wheel 檔；公司內部套件鏡像；公開 PyPI 但只限允許清單。
- 規則：只裝預先編譯的 wheel（不執行任何套件的安裝程式碼），每個檔案核對 SHA-256，授權條款比對 [license-allowlist.json](../../config/license-allowlist.json)，拒絕 `.pth` 這類會在啟動時執行的檔案。下載由 OEP 主程序做，解壓到專案套件資料夾，不在隔離容器裡下載。每個專案有一份鎖定檔，記錄名稱、版本、雜湊、授權與來源。新套件第一次加入要擁有者核准。

**(3) 終端機（`oep_terminal`）**

- **隔離模式（預設）：** 在第 1 層的隔離容器裡跑指令。指令以「程式加參數陣列」傳入，不經過 shell 字串，所以不能用管線、重新導向或串接指令。允許的程式清單很短：`python`、`git`（唯讀子指令）、專案設定的測試指令。
- **擁有者帳號模式（需授權，建議 1.0.19 先不開）：** 某些指令必須在真實環境跑（例如廠商命令列工具）。只允許清單內的程式加固定的參數樣式；清單外或標成高風險的指令（刪除、寫入專案外、網路、改設定、提權）每次都要擁有者在對話輸入一次性確認碼，沿用瀏覽器送出的作法（6 字元、10 分鐘、綁定這次指令內容）。
- 永遠禁止：系統管理員權限、修改登錄檔與服務、`Invoke-Expression` 一類的動態執行、下載後執行。

**(4) Office 能力（第 2 層）**

- 以 Workflow 能力和智能體工具兩種形式提供：
  - `office/outlook-draft@1`：建立 Outlook 草稿（收件者、主旨、內文、附件），**只存草稿，不寄出**。存好後可在 Outlook 開啟給擁有者檢查。
  - `office/outlook-read@1`（之後再做）：讀指定資料夾符合條件的郵件標題與內文，結果預設標成機密。
  - `office/excel-read@1`、`office/excel-write@1`：讀寫**已核准資料夾**內的活頁簿（指定工作表與範圍），寫入前先複製備份。
  - `office/word-fill@1`：以範本填欄位，或把 .docx 轉成文字與表格。
- 不需要 Office 程式的工作（讀寫 .xlsx、.docx）優先用第 1 層的 openpyxl、python-docx，在隔離容器裡做；只有巨集、重新計算、舊版 .xls、轉 PDF、Outlook 才用 COM。
- 安全：COM 腳本是 OEP 自己寫的固定程式，輸入逐欄檢查；路徑必須在授權資料夾內且不跨越連結；Excel 與 Word 以不可見、不顯示警告的方式開啟，結束時關閉；寫入前備份、寫入後回報雜湊；Outlook 一律只存草稿。

**(5) OCR 與欄位擷取（第 1 層＋既有服務）**

- `oep/ocr@1`：圖片或 PDF 轉成文字行與位置。先用 Windows OCR；Gateway 圖片模型依現有探測結果與分級規則使用。重用 BI 與名片已有的程式（`documentOcr`）。
- `oep/extract-fields@1`：給一份欄位定義（名稱、型別、範例），回傳每個欄位的值、在圖上的位置與信心。信心不足的欄位自動產生檢查點表單請人確認（沿用 AEP 檢查點表單設計，DECISIONS 2026-11-24）。名片分析和問卷擷取都用這個。
- 隔離 Python 也能透過代理呼叫 OCR（沿用 `bi.ocr` 的框架，改成通用的 `documents.ocr`）。

**(6) 裝置授權與代理（第 2 層）**

授權種類（在「設定 → 裝置與主機權限」逐項管理）：

- **TCP：** 主機加連接埠的白名單，例如 `192.0.2.10:5025`（SCPI raw socket）。可選 HiSLIP、VXI-11 的連接埠。
- **序列埠：** COM 埠名稱加允許的鮑率與格式。
- **ADB：** 裝置序號白名單，以及 `adb.exe` 的路徑與雜湊（OEP 不內附 adb，由擁有者或 IT 安裝）。
- **DLL：** 路徑白名單加簽章者與 SHA-256。沒有簽章的 DLL 要額外確認。
- **模式：** 只查詢／寫入需每次核准／寫入已核准（只建議用於模擬器或擁有者指定的實驗台）。
- **限制：** 每次呼叫逾時、每分鐘指令數、單次連線最長時間、到期日、適用的智能體、專案與 Workflow。

代理方式：

- TCP 與 ADB 由 OEP 主程序代為連線與執行。隔離程式呼叫 `oep_device.open("tcp:192.0.2.10:5025")`，OEP 核對授權後才開連線並轉送資料。
- 序列埠、VISA 與 DLL 在驅動主機程序執行（見 3.2）。
- 「只查詢」怎麼判定：SCPI 文字協定中以 `?` 結尾的指令視為查詢，其他都是寫入；`*RST`、校正、韌體更新、儲存設定一類列為高風險。二進位協定無法判定，整個授權視為寫入。驅動程式也要在自己的說明檔中逐項宣告操作是查詢、設定還是動作。
- **緊急停止：** 畫面頂端在有裝置連線時顯示紅色「停止所有裝置」按鈕，桌面版系統匣也有。按下後先送出驅動宣告的「安全狀態」指令（例如關閉輸出，最多 2 秒），再關閉所有連線並結束驅動主機程序。Telegram 的 `/stop` 也可觸發（擁有者決定，D5）。
- 試跑時，同一份驅動程式的連線自動換成模擬器，程式不用改。

**(7) Log 處理工具組（第 1 層）**

- OEP 自己寫的 Python 模組 `oep_logkit`，隨資料分析套件組附上：自動判斷編碼讀文字、以正規表示式或範本把 log 轉成表格、CSV 與 JSON 正規化、合併多份結果、通過與失敗統計、輸出 xlsx、csv、json 與簡單圖表。
- 智能體用 `oep_python` 呼叫它，做出滿意的結果後，再包成可重跑的 Workflow（參數是輸入資料夾和規格）。

### 3.4 產物要包成什麼

| 情況 | 選擇 | 例子 |
| --- | --- | --- |
| 教智能體一套判斷或做事方式，步驟會隨情況變 | **Skill** | 「如何解讀某種測試報告」、「問卷欄位定義」 |
| 同樣步驟、每次換輸入值，要能排程、從 Telegram 或表單執行 | **Workflow** | 每週把測試 log 整理成 Excel、名片批次匯入、量測後存 Outlook 草稿 |
| 需要自己的畫面、長期資料、背景收件或事件、或一組驅動程式加多個 Workflow | **外掛** | 某型儀器的驅動加操作頁加量測 Workflow |
| 需要在對話中被智能體互動式呼叫，或廠商已提供，或要給 OEP 以外的工具共用 | **MCP 伺服器** | 廠商的儀器 MCP、通用 SCPI 工具 |

判斷原則：

- 能用 Workflow 就不用外掛。外掛是給需要畫面、資料或背景工作的情況。
- 驅動程式一律拆成兩半：**協定核心**（純 Python，組指令、解析回應，可在隔離容器對模擬器測試）和**連線層**（由 OEP 代理或驅動主機提供）。
- 第一個版本（1.0.20）的驅動程式以「OEP 管理的驅動」形式安裝：協定核心加說明檔加授權需求，Workflow 用 `device/query@1`、`device/write@1` 呼叫，對話中由 OEP 轉成智能體工具。1.0.21 外掛能宣告工具後，驅動可以放進外掛一起發布。
- 智能體也可以產生 stdio MCP 伺服器，安裝時走現有「信任本機 MCP」的流程（雜湊固定）。為了讓這類工具能進 Workflow，新增 `mcp/call@1` 能力。

### 3.5 怎麼測試產生的能力

- **測試資料：** 合成資料優先；擁有者可指定測試檔（標記為測試資料，沿用分級）；不把真實機密內容寫進產物或測試檔。
- **模擬器（OEP 內附）：** SCPI 模擬器（可設定指令與回應表、延遲、錯誤碼、斷線）、逐行文字序列協定模擬器、假 ADB（固定的 `getprop`、`shell` 回應）。模擬器接在代理後面，所以驅動程式不知道自己在跟模擬器說話。
- **錄製與重播：** 經擁有者同意，可把一次實機查詢的往返紀錄存成重播檔，之後回歸測試用（寫入指令不錄製成可自動重播）。
- **Office 測試：** 在隔離的測試資料夾放範本檔；Outlook 草稿在試跑時只產生計畫，不碰 Outlook。
- **證明包內容：** 每個測試案例的輸入、預期與實際結果；模擬器往返紀錄；輸出檔雜湊；靜態檢查結果；套件鎖定檔；要求的授權；尚未涵蓋的情況。審核頁一律顯示。
- **安裝前的最低要求：** 至少一個成功的試跑；所有寫入步驟都有對應的檢查；驅動程式至少對模擬器跑過查詢、寫入、錯誤、逾時、斷線五種情況。

## 4. 內建智能體需要的 Skill

新寫的 OEP Skill（建議都是預設，授權 MIT，放在 `apps/adapter/default-skills/`）：

- **oep-workflow-builder：** 由 AEP 的 `aep-workflow-creator` 改寫（AEP 權利人已授權移植）。教智能體用目錄與格式工具、選能力、設計參數與檢查點表單（沿用 AEP 表單設計）、先試跑再送審、寫出審核說明。涵蓋網頁、Office、OCR 的 Workflow 寫法。
- **oep-skill-creator（更新）：** 改用新的送審工具，不再請擁有者手動匯入。
- **oep-log-analyzer：** 先抽樣看格式，再用 `oep_logkit` 轉表格，核對筆數與數字，輸出報表，最後提議包成 Workflow。
- **oep-instrument-driver-builder：** SCPI 與序列協定基本規則、協定核心與連線層分離、先模擬再上機、查詢與寫入的宣告、安全狀態、逾時與重試、緊急停止、驅動說明檔格式。
- **oep-test-harness-builder：** 怎麼產生合成資料、設定模擬器回應表、寫黃金檔（預期輸出）、整理證明包。
- **oep-plugin-developer（調整）：** 把 `skills/oep-plugin-developer` 改成同時支援內建智能體（用 `oep_python` 驗證與打包），列為內建智能體的預設 Skill。
- **oep-office-automation：** Office 能力的使用規則（先用檔案函式庫、必要時才用 COM、Outlook 只存草稿、寫入前備份）。

沿用的公開 Skill：

- 已內附：`hermes-xlsx`、`hermes-docx`、`hermes-pdf`（有了 `oep_python` 之後才真正可用）、`hermes-test-driven-development`、`hermes-systematic-debugging`、`business-cards`、`web-test`、`agent-browser`。
- 1.0.18 已核准的品質 Skill（obra/superpowers、addyosmani/agent-skills，MIT）：verification-before-completion、requesting-code-review、receiving-code-review、writing-plans、executing-plans、security-and-hardening、deprecation-and-migration、incremental-implementation。
- 1.0.18 已核准的精簡包（oh-my-opencode-slim，MIT）與 planning-with-files（MIT）。
- 可評估：`anthropics/skills` 的 mcp-builder（需先確認該資料夾授權）。

注意：精簡包裡的 clonedeps、worktrees、codemap 等是寫給有終端機的開發工具。內建智能體在 1.0.18 只有隔離 Python，終端機要到 1.0.19，所以這些 Skill 對內建智能體需要附上「改用哪個 OEP 工具」的說明，或先只授權給外部幫手型智能體。

## 5. 安全與核准模型

### 5.1 擁有者在什麼時候核准什麼

- **安裝：** 每個 Workflow、Skill、驅動、外掛、MCP 的安裝與每次更新，只能在本機 OEP 畫面核准。核准綁定定義與證明包的雜湊。
- **授權：** 每項主機資源（資料夾、Outlook 模式、TCP、COM、ADB、DLL、擁有者帳號終端機）在設定頁逐項核准，可設到期日，隨時撤銷。安裝時若需要新授權，在同一頁一起列出，但仍逐項勾選。
- **新套件：** 專案第一次加入某個套件時核准一次（版本或雜湊改變要再核准）。
- **執行時：** 對外有影響的動作在執行時再確認：Workflow 用檢查點表單；對話中的高風險終端機指令、儀器寫入用一次性確認碼或確認卡片。
- **無人值守：** 排程、Telegram、外掛事件觸發時，只允許查詢與只產生檔案的動作。儀器寫入、Excel 原檔寫入要等擁有者確認（是否允許在 Telegram 確認，見 D5）。

### 5.2 稽核

- 新增「建造與主機動作紀錄」：誰（哪個智能體、哪個對話）在何時建立、檢查、試跑、送審了什麼；擁有者核准或退回；每次使用授權（資源、模式、結果、耗時）；每個儀器寫入指令的內容（二進位只記雜湊與長度）；緊急停止事件。
- 不記錄文件內容、郵件內容、密鑰。紀錄在設定頁可篩選與匯出。

### 5.3 絕不繞過同意

- 智能體的工具只能「提案」，所有變更走擁有者既有的同意畫面。
- 對話內容、網頁內容、檔案內容、模型輸出都不能代替擁有者的確認（沿用瀏覽器送出確認碼的規則：確認碼只認擁有者自己打的訊息）。
- 交辦回合、排程回合不能核准任何東西。

### 5.4 機密資料規則

- 機密資料可以進隔離容器處理，因為容器沒有網路。輸出沿用來源中最嚴格的分級。
- Outlook、Excel、Word 讀出的內容預設是機密。
- 機密資料只能送公司 Gateway，不送外部幫手、公開網頁或 Share Platform。
- 產物（Workflow、Skill、驅動、外掛）不得內含真實機密資料；測試檔用合成資料或擁有者標記的測試檔，發布到 Share Platform 前要重新檢查。
- 本 repo 是公開的：公司內部的 Skill、驅動說明檔、儀器設定、網址都只存在擁有者的 OEP 資料或公司 Share Platform，不進 repo。

### 5.5 供應鏈規則

- **pip 套件：** 只裝 wheel、核對雜湊、比對授權允許清單、拒絕 `.pth`、每個專案有鎖定檔、新套件要核准。內附的資料分析套件組與現有 Python 套件一樣固定在 `config/runtime.pin.json`，進入 NOTICE 與 SBOM。
- **廠商 DLL 與驅動：** OEP 不內附、不上傳到 Share Platform（除非授權允許）。授權記錄路徑、簽章者、雜湊；檔案改變自動停用（同受信任本機 MCP）。外掛或驅動說明檔只寫「需要哪個簽章者與哪個版本的 DLL」，不內含 DLL。
- **外部執行檔（adb、廠商命令列工具）：** 由擁有者或 IT 安裝，OEP 固定路徑與雜湊，不自動下載（同 Gemini CLI 的 node.exe 作法）。
- **產生的程式碼：** 靜態檢查加擁有者審核加雜湊固定；更新要重新試跑與核准。

## 6. 分階段計畫

估計以「多個 AI 開發者並行、技術負責人審查與整合」計算，單位是日曆天，不含擁有者實機驗收。

### B0（1.0.18，與 OEP Doctor 和 Skill 包同版）：智能體自己建 Workflow 與 Skill、隔離 Python、log 處理

- 智能體撰寫工具：目錄、格式、檢查、送審、試跑、狀態（Workflow 與 Skill），與 Doctor 共用提案層；合併 TASKS C7／C8。
- 隔離 Python v2：`oep_python` 工具與 `run-python@1.1.0`，專案環境、資料分析套件組、放寬上限、輸出變成檔案或變更提案。
- `oep_logkit`、`oep-log-analyzer`、`oep-workflow-builder`、更新 `oep-skill-creator`。
- 證明包 v1 與審核頁「測試證明」分頁。
- 估計 6–8 天（3–4 個開發者並行）。相依：Doctor 的工具層設計；資料分析套件組的授權檢查與安裝包大小確認（D9）。

### B1（1.0.19）：Office、OCR、內網網頁、終端機、套件安裝

- 授權登記 v1（資料夾、Outlook 模式）與設定頁。
- Office 能力（Outlook 草稿、Excel 與 Word 讀寫）與 `oep-office-automation`。
- `oep/ocr@1`、`oep/extract-fields@1`，名片與問卷範例 Workflow。
- 讓產生的 Workflow 能以宣告的來源白名單操作內網網頁（D6）。
- `oep_terminal` 隔離模式與確認碼。
- 套件安裝器（wheel 匯入；鏡像或允許清單依 D2）。
- `oep-test-harness-builder`。
- 估計 7–10 天。相依：B0。

### B2（1.0.20）：儀器與裝置

- 授權登記擴充到 TCP、COM、ADB、DLL，緊急停止（網頁、系統匣、可選 Telegram）。
- 裝置代理：TCP、ADB；驅動主機：序列埠、VISA、DLL（ctypes、pythonnet）。
- 模擬器（SCPI、序列、假 ADB）與錄製重播。
- Workflow 能力 `device/query@1`、`device/write@1`、`mcp/call@1`；產生的 MCP 走信任流程。
- `oep-instrument-driver-builder`。
- 估計 10–14 天，另需擁有者在實驗台用一台真實儀器驗收約 2 天。相依：B0、B1 的授權登記。

### B3（1.0.21）：外掛建造

- 智能體以 Hello 範本產生外掛，在隔離環境驗證與打包，安裝走現有同意畫面。
- 外掛內的 Skill 與 Workflow 安裝後啟用；外掛可宣告智能體工具；驅動可放進外掛。
- 更新 `oep-plugin-developer`。
- 估計 8–12 天。相依：B2；BI 外掛自給化的主機 API v1（`t3/plugin-self-contained-foundation`），避免兩套外掛契約。

## 7. 需要擁有者決定的事

每項都列出選項，第一個是建議。

- **D1 Python 與終端機在誰的身分下執行？**
  - (建議) 預設只在隔離容器；擁有者帳號只用於 OEP 自己寫的 Office 能力與審過、雜湊固定的驅動。1.0.19 不開放擁有者帳號的自由終端機，之後依使用情況再議。理由：模型寫的程式以擁有者身分執行，等於可以讀取所有個人檔案與憑證。
  - 擁有者帳號終端機，加指令允許清單與每次確認碼。
  - 隔離容器以外一律不開放（儀器和 Office 都做不了）。
- **D2 pip 可以連網嗎？**
  - (建議) 先只用內附套件組與擁有者匯入的 wheel 檔；若公司 IT 有內部套件鏡像，改用鏡像（網址存在擁有者設定，不進 repo）。
  - 公開 PyPI，但只限允許清單、雜湊固定、每個新套件核准。
  - 完全不能加套件。
- **D3 Outlook 可以寄信嗎？**
  - (建議) 只存草稿，由擁有者在 Outlook 自己按寄出。
  - 允許寄出，但每封都要確認碼。
- **D4 儀器寫入怎麼核准？**
  - (建議) 預設只查詢；寫入每次執行都要確認（檢查點表單或確認碼），可選「本次執行全部允許」；「長期允許寫入」只用於模擬器或擁有者指定的實驗台。
  - 所有寫入每個指令都確認（安全但很難用）。
  - 授權後不再確認（不建議）。
- **D5 無人值守（排程、Telegram）能不能動儀器？**
  - (建議) 排程只允許查詢；寫入要擁有者確認；「在 Telegram 確認寫入」預設關閉，可由擁有者開啟；Telegram `/stop` 可觸發緊急停止。
  - 排程也可寫入（需長期允許）。
- **D6 產生的 Workflow 能不能操作內網網頁？**
  - (建議) 可以，但 Workflow 必須宣告來源白名單，安裝時顯示給擁有者；送出資料的步驟要檢查點；使用 OEP 專用 Edge 設定檔，需要登入時交給擁有者。
  - 只能操作公開網頁（今天的規則）。
- **D7 廠商 DLL 怎麼處理？**
  - (建議) 允許在驅動主機載入白名單路徑的 DLL，記錄簽章者與雜湊；沒有簽章的要額外確認。
  - 只用廠商簽章的 MCP 或執行檔，OEP 不直接載入 DLL。
- **D8 誰可以核准安裝與授權？**
  - (建議) 只有擁有者在本機 OEP 畫面。
  - 也允許在 Telegram 核准（不建議，手機上看不清程式碼與授權）。
- **D9 資料分析套件組要內附嗎？**
  - (建議) 內附 pandas、numpy 等（安裝包預估增加約 60–90 MB，實際以建置量測為準），log 處理一安裝就能用。
  - 第一次使用時從允許的來源下載（依 D2）。
- **D10 四個領域的順序？**
  - (建議) log 處理與 Workflow 建造（1.0.18）→ Office、OCR、網頁（1.0.19）→ 儀器（1.0.20）→ 外掛（1.0.21）。理由：前兩項風險最低、使用頻率最高，而且是後面的基礎。
  - 儀器提前到 1.0.19（需要先完成授權登記與緊急停止，B1 會延後）。
- **D11 內建智能體可以把建造工作交給外部幫手嗎？**
  - (建議) 可以，但只限公開或未分級資料，且不是預設；產物仍走同一套檢查、試跑與核准。
  - 不可以，只用內建智能體。
- **D12 OCR 可以把機密文件送 Gateway 圖片模型嗎？**
  - (建議) 沿用現有 BI 規則：先用本機 Windows OCR；Gateway 圖片模型只在模型探測通過時使用，公司 Gateway 視為內部服務。
  - 機密文件只用本機 OCR。

## 8. 風險與開放問題

- **Gateway 模型寫程式的能力：** 品質依公司 Gateway 提供的模型而定。對策：小步驟、範本、強制試跑、自動修正迴圈（沿用 coding-change 的最多 3 次修正），以及審核頁清楚列出未測到的部分。
- **驅動主機不是沙盒：** 擁有者審核是主要邊界。畫面與文件必須講清楚，避免誤以為有隔離。
- **安裝包變大：** 資料分析套件組會增加下載量（D9）。
- **Office 版本差異：** COM 行為依 Office 版本不同，需在擁有者電腦實機驗收（記憶中的原則：依賴真實服務的功能要在已安裝的 OEP 走一次）。
- **與 1.0.18 其他工作搶資源：** Doctor、公開 Skill 包同版進行；B0 若排不下，整體順延一版。
- **序列埠模擬：** Windows 的虛擬 COM 埠需要額外驅動（多為 GPL 核心驅動），所以模擬放在 OEP 代理層而不是作業系統層。

---

## Appendix A. Technical design (English)

### A.1 Current-state evidence summary

| Area | Evidence | Limit type |
| --- | --- | --- |
| Model tools | `sessionPermissions` starts with `{action:'*',resource:'*',effect:'deny'}` and only allows `oep_*` broker tools, Skills and trusted custom MCP tools (`apps/adapter/src/opencode/permissions.ts`). OpenCode `bash`, `edit`, `write` and `webfetch` are never allowed for owner sessions. | Security model |
| Workflow authoring | `WorkflowAuthoring.create` filters `targets.python`, `targets.coding` and `targets.checkpoint` out of the catalog; `suggestRevision` rejects any change to code steps (`apps/adapter/src/runs/workflow-authoring.ts`). Only the owner HTTP routes create drafts. | Security model + missing tool |
| Workflow run tool | `oep_workflow_run` runs approved, assistant-enabled Workflows only (`apps/adapter/src/opencode/broker-mcp.ts`). | Missing tool |
| Python | `runWorkflowPython`: 35 s, `dependencies: []`, input copy 4 MiB / 64 files, output 8 files / 64 KiB (`workers/workflows/run_python.py` `OUTPUT_LIMIT`). Runs through `runPythonJob` in an AppContainer with only the `registryRead` capability and no network (`scripts/windows/plugin-job.ps1`, `scripts/phase0/windows-job.cs`). Worker RPC is JSON over stdin/stdout (`workers/plugins/bootstrap.py`). | Missing runtime |
| Bundled Python | 3.12.10 embeddable (`config/runtime.pin.json`) plus hash-pinned wheels (`tests/oracles/requirements.txt`: openpyxl, pypdf, pypdfium2, defusedxml, et_xmlfile). The embeddable distribution has no `venv`, `ensurepip` or pip. | Missing runtime |
| Excel | `oep_workbook_write`: 1–4 sheets, string cells ≤ 512 chars (`apps/adapter/src/runs/workbook.ts`). | Missing tool (bulk) |
| Office COM | Outlook `Save()` draft and Excel COM writes exist only in `scripts/windows/company-workflows-office.ps1`, reachable through fixed company targets. | Missing tool |
| Browser | `oep_browser`/`oep_web_test` public origins only, submit needs a 6-character owner code (DECISIONS 2026-11-28). `oep/browser-operate@1.0.0` supports allowlisted intranet origins but `checkWorkflow` rejects company targets outside `companyWorkflowKind`. | Security model |
| OCR | `documentOcr(defaultOcr, knowledge.ocrVision, alias)` used by BI, business cards and SOP authoring; worker frame `bi.ocr`. | Missing tool (generic) |
| Devices | Only trusted stdio MCP (Authenticode signer + SHA-256, Job, normal network). No grant registry, no transport broker, no simulator. Workflows cannot call MCP tools. | Missing tool + runtime |
| Plugins | `pythonWorkers` run in the same AppContainer; plugin `skills`/`workflows` validate but never activate; no plugin-declared tools; generic RPC unversioned (`docs/reviews/PLUGIN_SDK_ASSESSMENT.md`). | Missing tool |
| Skills | `hermes-xlsx`/`hermes-docx` instruct openpyxl/python-docx usage that the built-in agent cannot execute. `oep-plugin-developer` is not a default Skill. | Missing runtime + skill |

### A.2 Authoring tools (broker MCP, proposal-only)

All tools are added to `apps/adapter/src/opencode/broker-mcp.ts` behind a new scope flag `builder` in `PermissionScope` (paired owner `web` turns only, because submissions are bound to the pairing that sent the turn; `channel` turns get `oep_python` only; never `delegation` from `main`, never `schedule`). Each call is bound to session, agent and project. None of them can approve, install or grant.

| Tool | Purpose | Notes |
| --- | --- | --- |
| `oep_capability_catalog` | Installed Workflows, Skills, drivers, MCP servers, plus the Workflow capability catalog with effect and input schema | Reuses `workflowCatalog`; adds descriptions and the grant each capability needs |
| `oep_capability_format` | Format reference for `workflow`, `skill`, `driver`, `plugin`, `mcp` | Static text served from the release |
| `oep_build_write` | Create or replace files in a build workspace (`<data>/builds/<build-id>/`) | Path rules from `scopedPath`; size caps; no links |
| `oep_build_check` | Static checks (A.6) | Returns structured findings |
| `oep_build_trial` | Run a Workflow in `preview` mode, a Python test, or a driver test suite against simulators | Records results into the proof bundle |
| `oep_build_submit` | Submit a build as a draft for owner review | Creates a Workflow draft via `CapabilityLibrary.importWorkflow`, a Skill revision (`state='checked'`), a driver draft, a plugin archive in the plugin preview path, or a prefilled MCP definition |
| `oep_build_status` | State of a build, review, install and grant requests | Status codes only |
| `oep_python` | Sandboxed Python (A.4) | Tier 1 |
| `oep_terminal` | argv-only command in the sandbox; owner-account mode behind D1 | A.5 |
| `oep_device` | Device query/write through the broker for installed drivers | Tier 2, grants required |

The tool set intentionally mirrors AEP's MCP (`aep_catalog`, `aep_workflow_format`, `aep_check_workflow`, `aep_submit_workflow`, `aep_run_workflow` with test values, `aep_status`), with install kept in the owner UI as in AEP Agent Web. Coordinate names and the proposal ledger with the OEP Doctor design so there is one proposal layer. Implemented: submissions are `ChatProposals` cards ([OEP_PROPOSAL_LAYER](OEP_PROPOSAL_LAYER.md)).

### A.3 New Workflow capabilities

Added to `capabilities` in `workflow-definition.ts`; each declares `effect` and a `grant` requirement that `checkWorkflow` resolves into the install review.

| Target | Effect | Grant | Preview behavior |
| --- | --- | --- | --- |
| `coding/run-python@1.1.0` | write | none (sandbox) | runs; outputs listed as planned |
| `oep/ocr@1.0.0` | read | none | runs |
| `oep/extract-fields@1.0.0` | model | none | runs; low-confidence fields raise a checkpoint |
| `office/outlook-draft@1.0.0` | write | `outlook:draft` | plan only |
| `office/excel-read@1.0.0` | read | `folder:<id>:read` | runs on a copy |
| `office/excel-write@1.0.0` | write | `folder:<id>:write` | plan only |
| `office/word-fill@1.0.0` | write | `folder:<id>:write` | plan only |
| `oep/browser-operate@1.1.0` | external | `web:<origin list>` | runs reads; submit steps need a checkpoint |
| `device/query@1.0.0` | external | `device:<id>:query` | simulator |
| `device/write@1.0.0` | write | `device:<id>:write` | simulator; real runs need a checkpoint before the first write |
| `mcp/call@1.0.0` | external or write (declared per tool) | trusted MCP + tool allow | dry-run unless the tool is declared read-only |

Rules carried over: code-bearing inputs must be `fixed`; plugin-event runs reject non-fixed code and prompts (existing check in `WorkflowService.start`); no checkpoint after the first write (existing `checkWorkflow` rule) is relaxed only for `device/write` sequences that declare a per-write confirmation.

### A.4 Tier 1 sandbox runtime

- **Environment layout.** `<data>/python-envs/<env-id>/site-packages` per project (or per agent). Base runtime staged as in `stagePython` (`apps/adapter/src/plugins/python.ts`), with the `python312._pth` extended by the env's `site-packages` and the OEP helper modules (`oep_logkit`, `oep_device`, `oep_ocr`). Env directories are read-only to the AppContainer SID.
- **Package install.** Owner-side installer in the adapter: resolve from the configured source (bundled pack, owner wheelhouse folder, mirror or allowlisted PyPI per D2), `--only-binary=:all:` semantics implemented by accepting only `.whl`, verify SHA-256 against the lock, check the `License`/classifier metadata against `config/license-allowlist.json`, unpack with the same rules as `scripts/release/bundled.mjs` (reject `.data` layouts, duplicates, `..`, absolute paths) and additionally reject `.pth`. Lock file `oep-env.lock.json`: `{name, version, sha256, license, source, approvedAt}`. No package code runs at install time.
- **Execution.** `runPythonJob` with `OEP_PLUGIN_WORKSPACE=1`, new limits from settings (default 600 s, 50 MiB output, 200 files, 1 GiB Job memory), stdout capped. Inputs are a staged copy (`createExternalCopy` / project `input`) and outputs come back as files or a `ChangeFile[]` proposal through `AssistantProjectFolders.stage`.
- **Brokered host calls from the sandbox** (JSON-RPC, existing framing): `documents.ocr`, `models.complete` (subject to classification), `device.open/send/receive/close`, `workflow.output`. No `socket`; the AppContainer has no network capability.
- **Data pack candidates** (license check before inclusion): numpy, pandas, python-dateutil, tzdata, charset-normalizer, python-docx, lxml (already pinned for SearXNG), pyserial, pyvisa, pyvisa-py, pythonnet (driver host only). Measure installed size in the release build before D9 is closed.

### A.5 Terminal

- Input `{program, args[], cwd: 'project'|'build', timeoutSeconds, approval?}`; no shell string. Programs resolve from a host-built allowlist with absolute paths and SHA-256 (python from the env, git from the existing project Git configuration with the same empty-config rules as `project-repository.ts`, project test commands from project settings).
- Sandbox mode: process created in the Tier 1 AppContainer with the staged copy as `cwd`.
- Owner-account mode (D1): Job with kill-on-close, environment scrubbed like `custom-mcp-stdio.mjs`, `cwd` pinned to the project folder; risky classification (non-allowlisted program, path argument outside the project, network-capable programs, `git push/reset/clean`, deletes) requires a one-time owner code bound to `{session, program, args digest}`, reusing the browser submit code store and its rule that only owner-authored messages written after the code was issued count.

### A.6 Static checks

- Workflow: `checkWorkflow`, grant resolution, binding validation, fixed-code rule.
- Skill: `parseSkill`, referenced tools exist and are granted to the target agent, no secrets.
- Python: `workers/builder/static_check.py` (stdlib `ast`): syntax; banned in Tier 1 (`subprocess`, `ctypes`, `socket`, `multiprocessing`, `os.system`, `os.exec*`, `importlib` on dynamic names, `eval`/`exec` on non-literal input); driver Tier 2 allows `ctypes`/`clr` only inside the declared transport module. Dependency imports must be in the env lock.
- Secrets: reuse `detect()` from `scripts/phase0/secret-scan.mjs` on all build files.
- Plugin: `scripts/plugins/package.mjs --validate` executed by the host on the build directory.
- Driver manifest: every operation declares `effect: query|configure|actuate`, timeouts, `safeState` commands, required grant kinds.

### A.7 Host grants and device broker

- **Migration** (number assigned at integration; Web is at v34 after `034_projects_root.sql`): `host_grants(id, kind, resource, mode, scope_agent, scope_project, scope_workflow, limits_json, expires_at, created_at, revoked_at, fingerprint)` where `kind ∈ {folder, outlook, web, tcp, serial, adb, dll, terminal}`; `host_grant_uses(grant_id, at, run_id, session_id, operation, effect, result, duration_ms, detail_digest)`; `capability_builds(id, kind, agent, session, project, state, files_digest, proof_json, created_at, submitted_at)`. Additive, `IF NOT EXISTS`, covered by upgrade reconciliation.
- **TCP broker** (adapter, Node `net`): pinned IPv4 from the grant (reuse `pinIpv4`), connect timeout, idle timeout, max session time, bytes and command rate caps; SCPI text mode splits on `\n`, classifies `?`-terminated commands as query and others as write, and a deny list (`*RST`, calibration, firmware, `:SYST:SEC`, file deletion) as high risk.
- **ADB broker:** owner-installed `adb.exe` pinned by path and SHA-256; `-s <serial>` enforced; subcommand allowlist (`get-state`, `getprop`, `shell` with an argv allowlist, `pull` into the run output, `push` only with write grant); no `install`, `root`, `remount`, `reboot` without write approval.
- **Driver host** (Tier 2): `python.exe` from the bundled runtime started as the owner in a Job (kill-on-close, memory cap), loading only the approved driver files whose digests match the install record, plus `oep_guard` which wraps `socket.create_connection`, `serial.Serial`, `pyvisa.ResourceManager.open_resource` and `ctypes`/`clr` loads against the grant list. Documented as defense in depth, not isolation.
- **Emergency stop:** `POST /api/devices/stop` (owner session + CSRF), desktop tray item, optional Telegram `/stop` (D5). Sequence: block new commands → send each open session's `safeState` (≤ 2 s total) → close sockets and handles → terminate driver host Jobs → record `host_grant_uses` rows → attention item.
- **Simulators** (`workers/simulators/`): `scpi_sim.py` (YAML/JSON response table with regex matches, state variables, delays, error queue, disconnect injection), `line_sim.py` (serial line protocol), `adb_sim.py`. In trial mode the broker routes the grant's resource to the simulator transport, so driver code is identical in trial and real runs. Optional record/replay of query transcripts with owner consent; write commands are never replayed automatically.

### A.8 Office capabilities

- New fixed script `scripts/windows/office-capabilities.ps1` (Windows PowerShell 5.1, like the company Office script), invoked with a JSON plan file and a result file; one operation per process; COM objects released in `finally`; `Visible=$false`, `DisplayAlerts=$false`; Excel/Word paths validated against the folder grant identity (inode and no reparse points, reusing `checkDirectory`/`scopedPath` semantics) and copied to a backup before write; result returns file SHA-256 and Outlook `EntryID` only.
- Outlook draft: recipients validated as addresses, attachments only from the run output or granted folders, `Save()` never `Send()`. `outlook-read` (later) returns bounded metadata and body text with `classification: confidential`.

### A.9 Proof bundle

```json
{
  "build": "uuid", "kind": "workflow|skill|driver|plugin|mcp", "digest": "sha256 of files",
  "checks": [{"id": "static.python", "result": "pass", "findings": []}],
  "trials": [{"case": "empty-log", "inputs": ["fixture:sha256"], "expected": "sha256|rule", "actual": "sha256", "result": "pass",
              "simulator": {"profile": "scpi-basic", "transcript": "file id"}}],
  "dependencies": [{"name": "pandas", "version": "x.y.z", "sha256": "...", "license": "BSD-3-Clause"}],
  "grants": [{"kind": "tcp", "resource": "192.0.2.10:5025", "mode": "query"}],
  "notCovered": ["real instrument timing", "Outlook profile with shared mailbox"]
}
```

Approval binds `{digest, proof digest}`; any file change resets the build to draft (same rule as `workflowRevisionChanged`).

### A.10 Packaging decision table (engineering view)

| Need | Artifact | Runtime | Grant surface |
| --- | --- | --- | --- |
| Instructions only | Skill | none | tools already granted to the agent |
| Repeatable steps, forms, schedule, Telegram | Workflow | Workflow engine; code steps in Tier 1 | per-capability grants resolved at install |
| Device protocol | Driver (1.0.20), later inside a plugin | protocol core in Tier 1 (trial) and driver host (real) | device grants |
| UI, state, intake, events | Plugin | plugin AppContainer worker | manifest permissions + host grants |
| Interactive tools for agents or non-OEP clients | MCP server | trusted stdio MCP (owner account, hash-pinned) | trust record + per-tool allow + `mcp/call` in Workflows |

### A.11 Code placement (proposed)

- `apps/adapter/src/runs/builder/` — `build-store.ts`, `build-tools.ts`, `proof.ts`, `static-check.ts`.
- `apps/adapter/src/runs/python-env.ts`, `python-installer.ts`.
- `apps/adapter/src/runs/host-grants.ts`, `device-broker.ts`, `driver-host.ts`, `terminal.ts`, `office-capabilities.ts`.
- `workers/builder/static_check.py`, `workers/python/oep_logkit/`, `workers/python/oep_device/`, `workers/python/oep_guard/`, `workers/simulators/`.
- `scripts/windows/office-capabilities.ps1`, `scripts/windows/driver-host-job.ps1` (Job without AppContainer).
- `apps/web/src/builds.js` (review pane proof tab), `apps/web/src/host-grants.js` (Settings page), e-stop control in the top bar.
- Default Skills under `apps/adapter/default-skills/` with `defaults.json` entries and NOTICE rows.

### A.12 Test plan per phase

- B0: contract tests for builder tools (no approval or install path reachable from the agent; delegated and scheduled sessions denied), env install with synthetic wheels (hash mismatch, `.pth`, disallowed license, `.data` layout rejected), `oep_python` limits and cancellation, log toolkit golden files, Workflow draft round trip in the browser gate.
- B1: Office script tests behind the existing live Excel gate with synthetic workbooks; Outlook draft test on a test profile only; OCR with synthetic card and questionnaire images; terminal allowlist and approval code tests; browser-operate allowlist tests against local fixtures.
- B2: broker unit tests (classification, rate limits, timeouts, deny list), simulator suites, e-stop end to end (safe state then kill, no orphan processes), driver host digest mismatch, owner bench test with one real instrument and the R&S MXO MCP via `mcp/call`.
- B3: plugin scaffold → validate → pack in the sandbox → install preview; plugin-declared tools permission tests; Skill/Workflow activation and removal.

### A.13 Rejected alternatives

- Enabling OpenCode's native `bash`/`edit`: the single OpenCode runtime runs as the owner for every agent; per-command restriction inside OpenCode is not an OS boundary.
- A second OpenCode runtime inside an AppContainer for development: duplicates session, model seat and MCP management, and still needs brokers for Office and devices.
- Granting AppContainer `internetClient`/`privateNetworkClientServer` to sandboxed code: cannot restrict hosts or ports without WFP, which the 2026-11-23 isolation decision rejected.
- Letting generated code drive COM directly: COM runs as the owner with full Office object models (send mail, run macros); fixed typed capabilities keep the effect surface reviewable.
- Virtual COM port drivers for serial simulation: kernel drivers with copyleft licenses and admin install; the broker-level simulator achieves the same test coverage.
