# OEP 任務清單復盤（docs/TASKS.md）

日期：2026-11-24（Asia/Taipei）。依據：main `0c6b561` 的 `docs/TASKS.md`（419 行）、`docs/PHASE3_REQUIREMENTS.md`、`docs/DECISIONS.md`、`docs/HANDOFF.md`、`docs/RELEASE_CHECKLIST.md`，以及 git 紀錄與分支 `phase-3e/aep-company-workflows`。
本文件只是建議，未修改任何 repo 檔案。文中「L數字」指 `docs/TASKS.md` 的行號。

---

## 1) 摘要

這份清單經過多輪需求變更，累積了很多「當時合理、現在已過時」的待辦，還有大量重複的「審核者補跑測試」。整理後：

| 類別 | 數量 | 說明 |
| --- | --- | --- |
| 建議移除或改寫（已被取代或已完成） | 26 項 | 其中 7 項需要擁有者或技術負責人確認後才關閉 |
| 互相衝突 | 9 組 | 4 組在 TASKS 內，5 組是文件之間（決策紀錄、需求、發行說明）不一致 |
| 重複可合併 | 8 群，共約 45 行 | 最大一群是 25 行「審核者補跑 web／excel／install／upgrade／backup」 |
| 仍有效 | 約 45 項 | 分成：週四發行關鍵、只有擁有者能做、只能在公司電腦做、後續階段 |
| 缺漏（有需求但沒有任務） | 12 項 | 公司 Workflow、名片／NCC、Share Platform 用戶端、模型選擇視窗 R23 等 |
| 需要擁有者決定 | 10 題 | 見第 7 節 |

**最重要的 5 個行動**

1. **週四交付哪一版要先決定。** 1.0.0 的 ZIP 來自 `23974df`；main 現在是 `0c6b561`，多了工作流程執行、表單與檢查點、Share Platform 用戶端、名片與 NCC。若改交新版，發行說明 `docs/releases/1.0.0-preview.md` 寫的「工作流執行尚未開放、分享平台規劃中」就不正確，版本號也要重新考慮（見第 7 節 Q1）。
2. **擁有者完成乾淨電腦驗收（L8）。** 這是週四前唯一真正卡住交付的項目：一般使用者權限安裝、真 Gateway、Telegram，然後擁有者核准。
3. **把 25 行「審核者補跑測試」合併成一條常設發行關卡**，並把已跑完的勾掉（技術負責人已在 1.0.0 與 `0c6b561` 跑過全部關卡，含 web、install、upgrade、backup、excel 與 bundled 安裝測試，全部通過）。
4. **補一筆決策紀錄：公司 Gateway 使用內網 HTTP 並接受。** 目前 `DECISIONS.md` 最新一筆（2026-11-24 同事預覽版）仍寫「公司入口使用 HTTPS，僅本機 loopback 可用 HTTP」，與實際程式（commit `11bc0a8`）和發行說明相反；L24 也還在等「可驗 TLS 的 HTTPS 入口」。
5. **在 TASKS.md 補上目前沒有任務的工作**：公司 Workflow（SDE 週報、release-package、sales-to-chipset，已在分支完成、待公司電腦實測與合併）、Share Platform 實測（需擁有者測試帳號）、R23 模型選擇視窗、chatrs 開啟 Vision、「日常／獨立資料夾」問題。

---

## 2) 建議移除（已被取代或已完成）

說明：「被取代」表示當初的前提被後來的決定推翻；「已完成」表示後面的工作其實已做完，但這條沒勾。

| 行 | 內容（簡述） | 為什麼過時 | 建議 |
| --- | --- | --- | --- |
| L7 | 審查者重跑 install、upgrade、backup、web、Excel | 技術負責人已於 1.0.0（`23974df`）和 `0c6b561` 跑完全部關卡並通過 | 勾選完成 |
| L24 | S2 真 Gateway 重測「待可驗 TLS 的 HTTPS 入口」 | 公司 Gateway 是內網 HTTP 且已接受（commit `11bc0a8`「Accept the company gateway over HTTP」；`DECISIONS.md` 2026-11-21「Owner 豁免結案並啟動 Phase 1」已允許 LAN 明文 HTTP）。而且 L56 已用真 Gateway 完成工具呼叫與 PDF→XLSX | 改寫成「真 Gateway 走 HTTP 已接受；key 權限範圍、認證異常行為列為 Gateway 管理員的已知風險（O-1/O-2）」，或直接結案 |
| L79 | GUI 外殼第二版驗收被執行中服務擋住 | 之後 L81、L83 的完整回歸都已通過，後來每次合併也跑過全部關卡 | 結案 |
| L86 | 通用工作台與設定分批交付，知識／審核／Telegram／排程隨 3a、3b、4 交付 | 被 Phase 3 分期計畫取代（`PHASE3_REQUIREMENTS.md` 第 5 節，「分步 5 由本計畫取代」） | 結案 |
| L87 | Phase 5 打包前完成 2b gate | 1.0.0 已打包並安裝到擁有者電腦，前提已不存在 | **需擁有者確認**：以擁有者豁免結案 |
| L111 | Main／BI bot 隔離、收件匣、寄件匣、`/ask` | L114（已勾）與 3B 切片 3（L234–L239）已完成 | 結案 |
| L112 | 即時／定時／Run Now 共用 claim、模擬時鐘 | L114 已驗模擬排程恢復；真實睡眠／登出已由擁有者免測（O-3b，`DECISIONS.md` 2026-11-21「Owner 免除 O-3b」） | 結案，保留「真實睡眠未驗」為已知限制 |
| L121 | 交付安裝、解除安裝、備份、回復、升級、回退腳本 | Phase 5B（L171）、5C（L176）已交付 | 結案 |
| L137 | Slice 1：工作台、日常設定、對話操作、專案隔離 | 這些是 GUI 重做之前的切片。2026-11-22 決定以 AEP 版型重做整個外殼（`DECISIONS.md`「GUI 外殼以 AEP 版型重做」） | 結案；若其中有仍需要的功能，另開新任務 |
| L143 | Slice 1b：對話區、右側面板、設定 | 同上 | 同上 |
| L148 | Slice 2A：逐 token 顯示、SSE 遺漏補齊、執行中工具取消 | 同上 | **需技術負責人確認**：「逐 token 串流」若仍想要，改成新任務 |
| L154 | Slice 2B：逐 token、PDF 首頁、文字產物差異 | 同上，且與 L148 重複 | 同上 |
| L159 | Slice 2C：輸入、專案與資料夾、關於 | 同上；設定頁後來重做（L80、L84） | 結案 |
| L188 | Slice 4A：通用 MCP、專案授權、資料範圍、憑證、備份 | 已被 Slice 4B／4C（L193、L197）、3B 切片 2b（L229）、MCP OAuth（L305–L307）、能力頁（L384–L386）涵蓋 | 結案 |
| L189 | Slice 4A：能力清單、技能安裝、新會話有效工具 | 能力頁（L384–L385）已完成 | 結案 |
| L223 | 後續切片完成執行隔離、通道、助理介面、交辦 | 3B 全部切片已合併（`HANDOFF.md`「2026-11-23 早上狀態」） | 結案 |
| L269 | 3I 切片 2 完成 Windows 隔離、原版 CLI、供應商驗收；切片 3 差異匯出 | 已被「簡化隔離」決策（`DECISIONS.md` 2026-11-23）與 L314、L316 取代；剩下的擁有者驗收已在 L274、L318 | 結案（與 L274、L318 重複） |
| L349 | Share Platform：待公司 Bridge 路由、套件政策、MCP/Plugin 上架合約、BI 讀者、離線租期確認 | 已確認 Share Platform 就是現有的 AEP Shared Capability Marketplace（`PHASE3_REQUIREMENTS.md` 第 7 節 D1）；用戶端已合併到 main（`4422f01`、`10cf0b6`） | 改寫成「擁有者提供測試帳號後，實機驗收 Share Platform 安裝與送審」；MCP/Plugin/BI 上架另列後續 |
| L350 前半 | 接 3E Workflow 執行與逐助理授權 | 已在 3E/3F 整合完成（`docs/reviews/INTEG_3E_3F_REPORT.md`：Share 的 Workflow 走草稿、試跑、核准） | 只保留後半「支援 AEP 非純指示 Skill 所需的工具」 |
| L366 | 由審核者整合 `integration/0.8` 並補跑 | 0.8 已整合（L333–L339），之後還有 0.10 | 結案 |
| L392 後半 | 再移植 AEP 名片及 NCC 改善計畫 | 已合併（`e226e6b`，`docs/reviews/PHASE3E_AEP_CARDS_NCC_REPORT.md`） | 改寫，只保留「外部來源助理與機密閘門、pytest 等測試環境」 |
| L405 | 複核實際匯出與 Gateway，合併 OCR 與能力頁 | 0.10 已合併 OCR 與能力頁（L409）；實際匯出問答已驗（L417–L418） | 結案；擁有者驗收併入第 5 節的擁有者項目 |
| L95 | 擁有者在同步資料夾做 3a 儲存庫讀取的去敏檢查與匯入 | BI 匯出資料夾現在走 BI Knowledge 外掛（L371），且已用真實 market-intel 匯出驗過（L418、`HANDOFF.md`「2026-11-23 晚」） | **需擁有者確認**：舊的 3a 讀取路徑是否還要驗 |
| L101 | Phase 3b GUI 對照剩餘功能與技術負責人獨立審查 | GUI 已重做，3b 後續改進已完成（L128–L132） | **需技術負責人確認**後結案 |
| L58 | 在 Windows VM 驗證 OpenCode 只能透過 relay 連 Gateway（旁路負例） | 沒有 VM；擁有者已多次免除 VM 類驗收（O-3b）。注意：「簡化隔離」決策只針對外部 coding agent，不直接涵蓋這條 | **需擁有者確認**：改列「已知風險、接受」或保留到有 VM 時 |
| L251 | 擁有者複核切片 4 驗收結果與合成截圖 | 擁有者已在實際安裝版（0.6.0 起至 1.0.0）使用這些畫面 | **需擁有者確認**後結案 |

---

## 3) 互相衝突

| # | 衝突內容 | 出處 | 建議 |
| --- | --- | --- | --- |
| B1 | **Gateway 是否必須 HTTPS**。決策紀錄最新一筆寫「公司入口使用 HTTPS，僅本機 loopback 可用 HTTP」；但程式已改為接受內網 HTTP（commit `11bc0a8`、`3bc3ddc`），發行說明也寫「可用 http:// 或 https://」。更早的 Phase 0 修訂又寫「新 relay 的真憑證限 HTTPS」。L24 還在等 TLS 入口 | `DECISIONS.md` 2026-11-24「同事預覽版的安裝與功能顯示」第 3 點；`DECISIONS.md` 2026-11-21「Owner 核准 Phase 0 gate 修訂」；`docs/releases/1.0.0-preview.md` 已知限制；L24 | 追加一筆新決策「公司 Gateway 內網 HTTP 可接受，金鑰明文傳輸風險由擁有者接受」，不要改舊紀錄；L24 依第 2 節改寫 |
| B2 | **外部來源能用哪些知識庫**。L319 寫「提供外部 CLI 的**公開**知識庫」。2026-11-23 簡化後改為「只擋機密，未分級可送」，但需求 11.1 第二段仍寫「知識查詢仍限於公開知識庫」 | L319；`DECISIONS.md` 2026-11-23「外部模型來源的使用方式與資料規則簡化」；`PHASE3_REQUIREMENTS.md` 11.1 | **需擁有者確認**：知識庫是否也改成「非機密即可」 |
| B3 | **「受限權杖」測試**。L318、L412 要求審核者補跑「使用限制權杖的外部幫手測試」；但低完整性 restricted token 的做法已被「專用 Windows 帳號＋ACL」取代 | L318、L412；`DECISIONS.md` 2026-11-23「Phase 3I 切片 2 驗證範圍」與「外部 coding 幫手採簡化隔離」 | **需技術負責人確認**：若只是測試名稱沿用，改寫成實際的測試指令名；若是舊做法，刪除 |
| B4 | **乾淨機器驗收：真電腦還是 VM**。L8 與發行清單用「乾淨 Windows 11 電腦」；L122、L172、L177、L182 用「乾淨 VM 或 Sandbox」 | L8、L122、L172、L177、L182；`RELEASE_CHECKLIST.md` 同事預覽版與 Owner 段 | 統一為 L8 的乾淨電腦，其他併入或結案 |
| B5 | **L7 與發行清單仍顯示審核者關卡未跑**，但實際已全部通過 | L7；`RELEASE_CHECKLIST.md` 第 10 行 | 勾選並註明 commit |
| B6 | **發行說明與 main 不一致**。發行說明說工作流「執行尚未開放」、分享平台「仍在規劃中」；main `0c6b561` 已可執行工作流程並有 Share Platform 用戶端（預設隱藏） | `docs/releases/1.0.0-preview.md`「預覽功能的預設值」；`docs/reviews/INTEG_3E_3F_REPORT.md` | 視第 7 節 Q1 決定：交 `23974df` 就不用改；交新版就要更新說明 |
| B7 | **Plugin 是否需要簽章**。需求 4.5 寫「只接受 OEP 開發團隊簽章的套件」；決策已改為不需簽章。TASKS 本身（L371）已依新決策 | `PHASE3_REQUIREMENTS.md` 4.5；`DECISIONS.md` 2026-11-23「Plugin 安裝暫不使用簽章」與「擁有者決定 Phase 3G-1 本機外掛安裝方式」 | 需求文件加註「已由 2026-11-23 決策取代」 |
| B8 | **外部 coding agent 登入方式與資料規則**。需求 11.1 仍寫「只能處理已標公開資料」及「建議 Claude Code 採 API key」；後來決策為訂閱登入、API key 只放進階，且只擋機密 | `PHASE3_REQUIREMENTS.md` 11.1 第 3、5 點；`DECISIONS.md` 2026-11-23「外部 coding agent 預設用訂閱帳號登入」 | 需求文件加註取代；TASKS（L316）已正確 |
| B9 | **交接文件過時**。`HANDOFF.md` 最後寫「整合中 `integ/3e-3f`、名片 NCC 進行中」，實際已合併到 main；Share Platform 決策仍寫「等待擁有者確認測試部署的 Bridge URL」 | `HANDOFF.md`「2026-11-24 上午」；`DECISIONS.md` 2026-11-24「Share Platform 暫定預設」 | 更新 HANDOFF；Share Platform 位置若已確定，追加決策 |

附註（不需處理）：L229（已勾）寫「暫停本機與私人網路 MCP」，後來被「擁有者信任的本機 MCP」（`DECISIONS.md` 2026-11-23）放寬。已勾的歷史紀錄可保留，只是閱讀時要知道已有新規則。

---

## 4) 重複可合併

### 4.1 「審核者補跑測試」（最大的一群）

以下各行內容幾乎相同，都是「審核者補跑 `test:e2e:web`、`test:e2e:excel`、`test:install`、`test:upgrade`、`test:backup`」：

- **只有這件事的行（15 行）**：L7、L203、L210、L216、L222、L230、L243、L261、L268、L280、L287、L301、L325、L366、L397
- **混在其他事項裡的行（10 行）**：L85、L293、L308、L318、L339、L342、L356、L374、L405、L412
- 加上 `RELEASE_CHECKLIST.md` 同事預覽版第 10 行。

**事實（2026-11-24）**：技術負責人已在 1.0.0（`23974df`）與目前 main（`0c6b561`，含工作流程、Share Platform、名片與 NCC）跑過全部關卡，含 web、install、upgrade、backup、excel 與 bundled 安裝測試，全部通過；擁有者的安裝版已升級到 1.0.0。

**建議**：上面 15 行直接刪除；10 行混合項目刪去「補跑測試」部分、保留其餘內容。在 TASKS.md 最上方放一條常設關卡，例如：

> **常設發行關卡（每次合併到 main 前）**：技術負責人在 OEP 與所有 OpenCode 程序關閉的狀態下，依 `HANDOFF.md`「驗證流程」跑完整清單（lint、typecheck、test、Chromium ×3、knowledge、ingest、telegram、mcp、compliance、native isolation、web、build:release、install、upgrade、backup、determinism、excel、bundled 安裝、scan），在合併紀錄寫下 commit 與結果。最近一次：`0c6b561`，全部通過。

### 4.2 乾淨機器驗收
L8、L73、L122、L172、L177、L182，加上 `RELEASE_CHECKLIST.md` 第 8–10、22 行。建議只保留 L8（週三乾淨電腦），其餘結案或改為指向 L8。

### 4.3 聽寫麥克風（整段複製）
L340–L342 與 L291–L293 一字不差，是 0.8 整合時複製進來的。刪除 L340–L342。

### 4.4 外部 coding agent 的擁有者驗收
L269、L274、L318。保留一條：「擁有者在測試機以系統管理員身分建立專用帳號，安裝官方 CLI，用訂閱帳號登入並驗收 ACL。」

### 4.5 loopback HTTP MCP 與 MXO
L395 後半與 L396。保留 L396。

### 4.6 `.oepkb` 知識庫成品流通
L365 與 L395 前半。合併成一條。

### 4.7 資料保留與清理政策
L107 後半（上傳來源的保留與清理）與 L116（`bi_sources` 保留期限）。合併成一條。

### 4.8 擁有者用真實資料驗收 BI
L356、L374、L380、L405、L412。HANDOFF 記錄 market-intel 真實資料已跑通（安裝、匯入、驗證、審核、發布、綁定）、L418 有真實匯出問答。建議合併為一條「擁有者用真實掃描文件驗收 OCR（等 Vision 開啟後再驗 Gateway 圖片辨識）」，其餘結案（**需擁有者確認**已滿意）。

另外：Phase 5 的 L124、L181、L183 都是「發行驗收／獨立審查」，可併入 4.1 的常設關卡加上一條「推送 GitHub 後確認第一次 Windows CI」。

---

## 5) 仍有效（依主題與優先順序）

優先順序：P0 = 週四前必須；P1 = 近期；P2 = 後續；P3 = 有空再做或列已知風險。

### 5.1 週四同事預覽版關鍵（P0）

| 項目 | 出處 | 誰 |
| --- | --- | --- |
| 決定週四交哪一版（`23974df` 的 1.0.0 或從 `0c6b561` 重建） | 缺漏，見第 7 節 Q1 | 擁有者 |
| 乾淨電腦、一般使用者權限、真 Gateway、Telegram 驗收，核准後交付 | L8；`RELEASE_CHECKLIST.md` 第 8–10 行 | 擁有者 |
| 解除安裝確認程式與捷徑移除、資料保留 | `RELEASE_CHECKLIST.md` 第 10 行 | 擁有者 |
| 交付 bundled ZIP、SHA-256 與快速開始指南 | `RELEASE_CHECKLIST.md` 第 7 行 | 技術負責人 |
| 若重建新版：更新發行說明（工作流、分享平台的描述）並重跑關卡 | B6 | 技術負責人 |
| 追加 Gateway HTTP 決策紀錄 | B1 | 技術負責人 |

### 5.2 只有擁有者能做（P1）

| 項目 | 出處 |
| --- | --- |
| 提供 Share Platform 測試帳號（邀請） | `HANDOFF.md`「2026-11-24 上午」；TASKS 無對應項目 |
| 請 chatrs 管理員為 gpt-5.x 開啟 Vision | `HANDOFF.md`；TASKS 無對應項目 |
| 回答「日常／獨立資料夾」問題 | TASKS 無對應項目，見第 7 節 |
| 外部 coding agent：建立專用帳號、安裝官方 CLI、訂閱登入驗收 | L274、L318（合併） |
| 在自己的 Edge 確認麥克風提示與語音服務 | L293 |
| 確認 Gmail 帳號與組織政策（MCP OAuth） | L308 |
| 原生選檔視窗、檔案總管與安裝版的本機附件參照 | L331 |
| 用真實掃描文件驗收 OCR | L380 |
| 授權與來源審查（AEP provenance、授權例外清單） | L182；`RELEASE_CHECKLIST.md` Owner 段 |
| 撤銷舊 GitHub token、BotFather `/setjoingroups`、是否清理約 4 GB 舊檔 | `HANDOFF.md`「已知問題」；TASKS 無對應項目 |
| 決定何時推送 GitHub（推送後才能跑第一次 Windows CI，L181） | `HANDOFF.md`：`origin/main` 停在 `6c280d4` |

### 5.3 只能在公司電腦或公司網路做（P1）

| 項目 | 出處 |
| --- | --- |
| 公司 Workflow 實測（SDE 週報、release-package、sales-to-chipset），通過後合併分支 | 分支 `phase-3e/aep-company-workflows`；`docs/design/COMPANY_WORKFLOWS_LIVE_TEST.md`（分支內）；TASKS 無對應項目 |
| 公司 MXO AI MCP 與真實儀器驗收；loopback HTTP MCP 的執行檔身分 | L396 |
| Share Platform 實機安裝與送審（需測試帳號） | L349 改寫 |
| 真 Gateway 的圖片附件與完整錯誤契約（等 Vision） | L57 |

### 5.4 後續階段（P2）

- 工作流程剩餘對等功能：其他動態選項來源、語意執行路由、聊天卡片完整紀錄（L391，名片報告「Remaining parity」已列出細項）。
- 工程工作流程的外部來源助理與機密閘門、pytest 等測試環境（L392 改寫後）。
- 工作流程的外掛／MCP 能力目錄、AEP 進階參數與重試（L393）。
- Skill 腳本以 Windows Job 隔離並逐助理授權；R20「產生 Skill」流程（L394）。
- `.oepkb` 匯出／匯入（L365＋L395 合併）。
- Share Platform 支援 AEP 非純指示 Skill 的工具（L350 後半）。
- 外部 CLI 的知識庫與檔案 MCP 工具，Telegram 外部來源附件與交辦（L319，先解 B2）。
- 3I 正式 scratch 容量、收據復原、子會話（L275）。
- BI：新帳號以 UUID 來源鍵收件（L240）、新帳號重送不確定通知（L241）、Web 直接對話查收件狀態與補件（L260）。
- 兩個真 bot 的 smoke 測試與獨立審查（L113）。
- 資料保留與清理政策（L107＋L116 合併）；3b-R6 擷取欄位值是否由引文支持（L107 前半，3G 已做逐欄引文驗證，**需技術負責人確認**剩餘範圍）。
- 遠端 MCP 成功與各失敗原因的 Chromium 驗收（L198，**需技術負責人確認**是否已被 OAuth 驗收涵蓋）。
- SBOM、NOTICE、操作文件含睡眠／登出限制（L123）。

### 5.5 技術債與已知風險（P3）

- Phase 1 前置補強的小修正：L43、L46、L47、L48、L49、L50。可一次清掉，或明確列為接受的風險。
- Phase 0 遺留的 UNVERIFIED：L23（S1）、L26（S4 overflow）、L27（S5 完整 proxy）。OEP 現在每天在原生 Windows 上執行，建議移到「已知風險」區，不再當待辦。
- L58 VM 出口驗收（見第 2 節，需擁有者確認）。

---

## 6) 缺漏（有需求或已做，但 TASKS.md 沒有）

| # | 缺漏 | 狀態 | 依據 |
| --- | --- | --- | --- |
| E1 | 公司 Workflow：SDE 週報（含 Skill）、release-package、sales-to-chipset | 已在分支 `phase-3e/aep-company-workflows`（`ef129c8`、`0f32a04`）完成並記錄關卡；公司電腦實測未做、未合併 | 分支內 `docs/reviews/PHASE3E_COMPANY_WORKFLOWS_REPORT.md`；`DECISIONS.md` 2026-11-24「優先移植的 AEP Workflow」 |
| E2 | AEP 名片（14 個 Workflow、寫入前審核）與 NCC 改善計畫 | 已合併 main（`e226e6b`），TASKS 只在 L392 寫「再移植」 | `docs/reviews/PHASE3E_AEP_CARDS_NCC_REPORT.md` |
| E3 | 3E 工作流程與 3F Share Platform 整合（Web v15–v17，名片 v18） | 已合併 main | `docs/reviews/INTEG_3E_3F_REPORT.md` |
| E4 | Share Platform 用戶端實測需要擁有者測試帳號 | 待擁有者 | `HANDOFF.md`「2026-11-24 上午」 |
| E5 | R23 對話中的模型選擇視窗（來源欄、搜尋、推理強度） | 沒有任何任務 | `PHASE3_REQUIREMENTS.md` 11.5 |
| E6 | 「日常資料夾／獨立資料夾」問題待擁有者回答 | 沒有任務也沒有文件記錄問題內容 | `GUI_LAYOUT.md` 第 28 行；`PHASE3_REQUIREMENTS.md` 2.1 |
| E7 | chatrs 管理員為 gpt-5.x 開啟 Vision（影響 Gateway 圖片辨識、名片照片 Gateway 備援） | 待擁有者 | `HANDOFF.md` |
| E8 | 週四 1.0.0 交付本身（版本選擇、交付物、同事指南） | TASKS L3–L8 只有部分 | `RELEASE_CHECKLIST.md` 同事預覽版 |
| E9 | 決策紀錄缺「Gateway 內網 HTTP 可接受」 | 只存在於 commit `11bc0a8` 訊息 | 見 B1 |
| E10 | 預設 20 個 Skill 的確認：需求 10.3 仍標「待擁有者確認」，且其中來源 C（公司 Skill）要經 Share Platform 才能裝 | 能力頁已啟用內附 Skill（`DECISIONS.md` 2026-11-23「能力集中管理」），但沒有任務追蹤哪些已內附、哪些待 Share Platform | `PHASE3_REQUIREMENTS.md` 10.3、10.6 |
| E11 | 尚未開始的 Phase 3 分期：3C 觸發與工作佇列、3D 記憶（重要會話、累積資料集；名片已部分實作）、3H 自我成長、3J WhatsApp（依決議最後做）、Copilot（暫緩） | 無任務 | `PHASE3_REQUIREMENTS.md` 第 5、7 節 |
| E12 | `HANDOFF.md` 需更新到 main `0c6b561` 的狀態 | 過時 | 見 B9 |

不需要補任務的（依決議）：Redmine 與排程 Skill（擁有者排除，`PHASE3_REQUIREMENTS.md` 10.1）；Plugin 簽章（擁有者決定不需要）。

---

## 7) 需要擁有者決定的問題

1. **Q1 週四交哪一版？** (a) 已安裝在你電腦上的 1.0.0（`23974df`，功能較少但你已在用）；(b) 從目前 main 重建（多了工作流程執行、表單、Share Platform 用戶端、名片與 NCC，預設都隱藏）。選 (b) 要更新發行說明，也可能要改版本號（例如 1.0.1 或 1.1.0），並請你再升級一次自己的安裝版。
2. **Q2 Gateway 用 HTTP 的風險接受。** 公司 Gateway 是內網 HTTP，金鑰在內網以明文傳送。是否同意記錄為「接受」？（技術負責人據此追加決策紀錄，並關閉 L24 的 TLS 前提。）
3. **Q3 外部 coding agent 能讀哪些知識庫？** 現在資料規則是「只擋機密」；知識庫是否也一樣，還是仍只限「公開」知識庫？（B2、L319）
4. **Q4 乾淨機器驗收以真電腦為準？** 若是，VM 相關項目（L122、L172、L177、L182）一起結案。
5. **Q5 是否同意以下舊項目直接結案？** L87（打包前完成 2b gate）、L95（3a 同步資料夾匯入）、L251（切片 4 截圖複核）、L58（VM 出口旁路驗收，改列已知風險）。
6. **Q6 「日常資料夾／獨立資料夾」的問題**：請回覆先前的提問，回覆後補進 TASKS 與需求。
7. **Q7 Share Platform 測試帳號**：何時可以建立並寄邀請？
8. **Q8 Vision**：是否已請 chatrs 管理員開啟 gpt-5.x 的 Vision？沒開時，名片照片與掃描文件只能用 Windows OCR。
9. **Q9 預設 20 個 Skill 清單**（需求 10.3）是否確認？哪些公司 Skill 要等 Share Platform 才裝？
10. **Q10 R23 模型選擇視窗** 要排在週四之後的第一優先嗎？還是先做公司 Workflow 實測與合併？
