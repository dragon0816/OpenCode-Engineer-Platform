# OEP 1.0.11 桌面封裝評估

2026-11-26 至 11-27 · Windows 11 x64 · 基線 `b56942c`

## 結論

**OEP 可以做成使用者直接從開始功能表開啟的 Windows 桌面程式。若決定採用 Electron，建議先做薄外殼，讓現有 Node 服務在獨立程序執行。** Electron 負責視窗與少量 Windows 互動，沿用現有介面、背景程式、資料庫和回退流程。先保留套件內的 Node、Python 和 OpenCode，讓使用者無須另外安裝這三項。現行備份、升級及回退仍有 PowerShell 7 的維護需求。若要在乾淨機上連維護都零額外安裝，需另外隨附或改寫這部分。

第一輪用 **3–5 人日**做原型，在乾淨的 Windows 11 電腦對照 Electron 與共用 WebView2。若部署環境已有可用的 WebView2、允許它更新，而且主要需求是把 OEP 放進自己的視窗，優先採 WebView2。若需要把瀏覽器引擎固定在經驗證的版本、離線安裝，或不依賴共用引擎狀態，採薄 Electron。薄 Electron 的可發行版本約 **23–37 人日**，含原型。

以保留 Node 和 Python 計算，Electron 每個版本約需 **815–825 MiB**，目前的 bundled 版約 **454 MiB**。共用 WebView2 的 OEP 套件約 **455–470 MiB**。新舊兩版同時保留時，程式磁碟用量約翻倍，另需預留資料備份和升級暫存空間。

## 1. 對 1.0.11 的影響

現行使用者入口是 `scripts/windows/Start-OEP.ps1`，bundled 捷徑透過 `Start-Bundled-OEP.vbs` 呼叫它。Node 的 `apps/launcher/src/web.ts` 在自己的程序內啟動 adapter（提供介面和處理本機請求的服務）。它透過 `runtime.ts`、`supervisor.ts` 和 `runtime-job.ps1` 啟動受 Windows Job 管理的 Node worker 和 OpenCode。Windows Job 是讓 Windows 統一追蹤、終止一組程序的機制。Adapter 只在 `127.0.0.1` 監聽，`browser.ts` 以 PowerShell `Start-Process` 走 Windows 的預設瀏覽器關聯，交付一次性配對網址。

原始碼與題述有兩處差異。正式版本機檔案與資料夾選擇使用真正的 Windows Forms 對話框，測試可注入假的選擇器。1.0.11 發行包則用可信來源提供的 ZIP SHA-256 核對值及逐檔清單驗證完整性，目前是未簽署的 ZIP。 [現行啟動器](../../apps/launcher/src/web.ts) · [檔案選擇器](../../apps/adapter/src/runs/reference-picker.ts) · [發行操作](../OPERATIONS.md)

### 必須改

| 項目 | 檔案與施工範圍 |
| --- | --- |
| 交付桌面視窗與服務生命週期 | 新增 Electron 主程序入口，例如 `apps/desktop/`，以自己的 OEP 視窗載入服務回傳的配對網址。`apps/launcher/src/web.ts` 已有 handoff 但連在測試入口，正式新增 desktop 模式，抽出正式就緒、停止、重新配對的介面，保留原版 browser 模式。子程序就緒後用私有的父子通道交付實際網址，票證留在記憶體。開啟失敗有明確錯誤和清理，設定重啟服務時重新握手。保留 `apps/launcher/src/main.ts` 的 CLI 入口。 |
| 單一實例與退出 | Electron 用 `app.requestSingleInstanceLock()` 讓重複啟動聚焦既有視窗。Node 端保留 `browser.ts` 的資料根 named pipe 和 `runtime-job.ps1` 的每使用者 runtime mutex，並協調舊版捷徑、登入啟動、桌面第二次開啟及維護；新版和舊版不能同時寫入同一份資料。用明確關閉協議等待服務、工作程序退出。Electron 崩潰時子程序也須能退出，繼續驗證 Windows Job 清理結果。 |
| 配對與視窗權限 | 保留 `apps/adapter/src/http/auth.ts` 的 Host、Origin、SameSite/HttpOnly cookie、CSRF（防跨站請求）與一次性配對。Electron 的顯示程序（renderer）啟用 `contextIsolation`、`sandbox`，停用 `nodeIntegration` 和 WebView 標籤。限制頂層導覽、彈窗、新視窗、下載與權限到該次就緒的 OEP origin 和明確允許的操作。主程序持有配對網址，使用獨立瀏覽器 session；服務重啟後丟棄舊 origin 的授權並重新配對。 |
| 外部連結與登入 | 接管 `apps/web/src/app.js`、`markdown.js`、`document-preview.js`、`external-helpers.js` 的外連及 `window.open`。通過驗證且由使用者操作的 HTTP(S) 網址交給系統預設瀏覽器；保留文件連結的確認。另處理同源 PDF、`blob:` 和下載。MCP OAuth 繼續由 `apps/launcher/src/runtime.ts`、`apps/adapter/src/opencode/mcp-oauth*.ts` 經預設瀏覽器完成登入及回呼，和開啟工作台使用不同的 handoff。外部提供者的既有登入流程也逐一驗收。 |
| 麥克風權限與語音能力 | 在該視窗的 Electron session 安裝權限查核與請求處理器，預設拒絕，只讓使用者主動在可信 OEP 主頁要求音訊擷取，並尊重 Windows 麥克風隱私設定。`apps/web/src/voice.js` 要能識別桌面環境、顯示 Windows 權限指引、維持鍵盤輸入，並在桌面引擎無法提供語音辨識時以可理解的方式停用聽寫。原型須用實際麥克風驗證繁中辨識；通過錄音授權只證明可以收音。如果要補上新辨識服務，需另確認是否會把音訊傳出。 |
| 發行、捷徑與維護 | `scripts/release/build-release.mjs`、`bundled.mjs` 和 `package.json` 新增獨立的 Windows x64 desktop 發行與版本鎖定。調整 `apps/launcher/src/paths.ts` 及封裝配置，讓 Node、Python、OpenCode、PowerShell scripts、清單、workers 和現有靜態資產能從真實檔案路徑載入。使用 ASAR（Electron 應用程式封存格式）時只把適合的外殼資產放入，跨程序取用的資產保留在檔案系統。 |
| 安裝、升級、回退、卸載 | `Install-OEP.ps1`、`OEP-Maintenance.ps1` 的捷徑、先決條件與執行檢查要認得桌面 EXE。開始功能表和選配的桌面／登入捷徑指到正確版本，`Uninstall-OEP.ps1` 移除對應程式與捷徑並保留資料。`Upgrade-OEP.ps1`、`Rollback-OEP.ps1`、`OEP-Upgrade.ps1` 要驗證並停止該安裝的桌面外殼和 Node 服務，再移轉資料、切換 `current.json`。保留舊式 Node 啟動與回退相容路徑。擴充 `config/release.manifest.json` 的版型辨識和檔案清冊，將 runtime、外殼、程式庫與素材納入逐檔驗證。 |

### 應改

| 項目 | 建議 |
| --- | --- |
| 視窗關閉、系統匣與停止 | 現行關瀏覽器不會停止背景工作。桌面版可用 Windows 系統匣圖示維持同樣語意，提供「開啟 OEP」和「停止服務並結束」。在第一次關閉視窗時說明仍在執行。統一視窗、系統匣、安裝器停止和現有網頁停止動作。測試鎖屏、睡眠恢復、登出與無遺留程序。 |
| 檔案與資料夾選擇 | 原型沿用 `reference-picker.ts` 和 `Pick-OEPLocalReference.ps1`。若視窗焦點或使用體驗需要改善，再讓 Electron 擁有 `dialog.showOpenDialog`，透過既有 `ReferencePicker` 注入點接入。保留 `local-references.ts` 與 `http/chat.ts` 對路徑、檔案身分、會話唯讀授權的查核。繼續支援既有拖放／貼上、工作流和 BI 選資料夾；若新增拖放轉原始路徑，僅對使用者實際交付的檔案和指定操作開放。 |
| 通知 | `apps/web/src/jobs.js` 顯示通知紀錄，Telegram/BI 已有通知投遞和工作台帳。若增加 Windows 通知，由主程序依已驗證的工作事件發送，使用穩定 Windows AppUserModelID 與捷徑。預設不在鎖定畫面露出文件、訊息或路徑，點擊只導回既有受驗證的工作畫面。同步測試通知去重，保留現有台帳。 |
| 程式簽章 | 給正式 Windows 安裝器與自有 EXE 加可信的 Authenticode 數位簽章和時間戳，保留供應商簽章。將簽完的內層檔案寫入清單後再產外層安裝器。另為發行清單或發布中繼資料加可用內建信任金鑰驗證的簽章，獨立於逐檔 SHA-256；發行物料清單（SBOM）與授權公告納入 Electron/Chromium 和其他新增元件。簽章提供發行者身分，Windows 信譽警示仍需乾淨機實測。 |
| 升級體驗 | 首版讓簽過的 EXE 安裝器或維護入口沿用 `OEP-Maintenance.ps1`、`OEP-Snapshot.ps1`、`OEP-Upgrade.ps1` 的暫存、驗證、快照、資料庫遷移、失敗回復和指標切換。可以提供檢查版本與連到下載；自動下載及就地更新留到後續。若導入自動更新，由它驗證發行者、版本、完整性，並觸發原有維護交易。避免安裝器另外管理一套版本切換。 |

### 可沿用

| 項目 | 沿用範圍與驗證重點 |
| --- | --- |
| Node、Python、OpenCode | 薄外殼版保留 `config/runtime.pin.json` 的 Node 24.14.1、Python 3.12.10、現有 Python 套件與 `config/opencode.pin.json` 固定的 OpenCode 2.3.2。保留 `supervisor.ts` 的版本、SHA-256、OpenAPI 和 client lock 核對與上游驗證。Python 保持 `-B` 和 `PYTHONDONTWRITEBYTECODE`，避免 1.0.10 的 `.pyc` 污染發行清單問題。 |
| Job、受限權杖、AppContainer | `job-object.ts`、`runtime-job.ps1`、`runtime-worker.mjs`、`scripts/phase0/windows-job.cs` 繼續管理 OpenCode 等程序。保留 `plugin-job.ps1` 的 AppContainer（Windows 限權容器），以及外部幫手既有的不同帳號、權杖及資料夾 ACL 設計。新外殼需驗證由安裝路徑啟動時的繼承、等待和關停。Electron 的網頁沙箱和 Windows 工具隔離各自適用於不同程序。 |
| 憑證與資料 | 保留 Windows Credential Manager、同一 Windows 使用者範圍的 DPAPI 加密、`apps/adapter/src/runs/custom-mcp-credentials.ts`、`external-helper-native.cs` 及 MCP OAuth 的儲存方式。沿用資料根與資料庫格式，桌面瀏覽器設定和快取放在不同於發行目錄的專屬位置。瀏覽器版與桌面版的 cookie、localStorage、瀏覽器權限分開，既有資料庫設定納入遷移驗收，個人偏好視需要用明確允許清單移轉。 |
| 本機瀏覽器搜尋 | `apps/launcher/src/browser-search.ts` 和 `edge-cdp.ts` 繼續使用獨立的 headless Edge，以 CDP（瀏覽器自動控制介面）操作暫時設定檔。搜尋和工作台視窗使用不同程序及瀏覽資料。Edge 和 WebView2 是兩個不同的安裝元件，`Check-OEP-Prereqs.ps1` 已各自檢查；有 WebView2 仍需確認 Edge 搜尋可用或正確顯示不可用。 |
| 網頁安全及預覽 | 保留 `apps/adapter/src/main.ts` 的 CSP（限制網頁能載入與執行什麼）、`apps/web/src/document-preview.js` 的空權限 sandbox、`srcdoc` 內嵌預覽和獨立 CSP。保留 PDF.js 的同源 Worker、圖片與文字讀取限制。桌面瀏覽器必須通過腳本、表單、外連載入和導覽隔離測試；外部原始 HTML 留在隔離預覽。 |

## 2. 架構取捨

| 選項 | 優點 | 成本與適用條件 |
| --- | --- | --- |
| **A．薄 Electron + 獨立 Node 服務** | 沿用 Web UI 和大部分 OEP 邏輯，桌面視窗與服務可各自失敗和重新啟動。Chromium 與產品一起固定版本。 | 每個版本多約 357 MiB 的 Electron。需要持續發行 Chromium 安全更新，並管理父子生命週期。若選 Electron，建議採此方案。 |
| **B．Adapter 移入 Electron 主程序** | 少一個 Node adapter 程序，可直接使用部分桌面 API。若維護工具和所有 Node 子程序也順利移轉，最終可少帶約 87 MiB 的 Node。 | HTTP、SQLite、同步 Windows 檢查、排程、憑證和桌面權限集中到同一主程序。較難隔離停頓、崩潰或安全問題；OpenCode 與受限 workers 仍為獨立執行檔。除非有已量測到、只能靠合併解決的問題，暫緩。 |
| **C．共用 WebView2 + 獨立 Node 服務** | 可選小型 .NET WebView2 host 或 Tauri（Rust 外殼），共用 Windows 的 Evergreen 瀏覽器執行環境，OEP 每個版本額外負擔小。對可管理的 Windows 電腦合適。 | 需要確認 WebView2 調度、更新或離線安裝政策。共用引擎版本由裝置環境管理，需維護相容測試；語音、下載、權限和自動化同樣需實測。Tauri 保持最少 commands/權限，.NET 採精簡 host 並確認所需 .NET 執行環境。若要求固定或隨附 WebView2，需另估執行環境大小。 |

薄外殼的程序邊界保護桌面生命週期，實際的本機資料隔離仍由 Windows 使用者、受限工具和介面授權提供。以私有父子通道傳就緒、停止及配對資料，除了視窗需要的配對網址，憑證與模型／工作資料由原 Node 服務處理。第一階段可完全不提供 preload（讓網頁呼叫桌面功能的橋接腳本）；新增桌面選檔等功能時才提供小型、逐項授權的介面。

## 3. 下載與磁碟用量

| Windows x64 發行方式 | 完整下載（MiB） | 單版安裝（MiB） | 每更新保留舊版的增量（MiB） | 同時保留兩版（MiB） |
| --- | ---: | ---: | ---: | ---: |
| 現行標準 ZIP（另備 Node／Python） | 339 | 333 | +333 | 666 |
| 現行 bundled ZIP（含 Node／Python） | 465 | 454 | +454 | 908 |
| A．薄 Electron（含 Node／Python） | 345–420 | 815–825 | +815–825 | 1,630–1,650 |
| C．薄 WebView2（含 Node／Python，共用 Evergreen） | 205–255 | 455–470 | +455–470 | 910–940 |

前兩列使用評估提供的現況數字，沿用 Windows 二進位大小的近似口徑（1 MiB = 1,048,576 位元組）。標準版的細項為 `vendor/opencode` 249、`node_modules` 79、`apps` 3.6，bundled 另外帶 `vendor/node`、`vendor/python`。現有建置用 ZIP level 0（儲存、不壓縮），所以 ZIP 數字適合作現況基線。量測只使用公開的官方套件。

**官方 Electron 實測。** 從官方最新穩定版下載 Windows x64 `electron-v45.5.0-win32-x64.zip`，以官方 `SHASUMS256.txt` 核對後解包。ZIP 為 **158,528,093 bytes（151.2 MiB／158.5 MB）**，73 個檔案合計 **374,718,586 bytes（357.4 MiB／374.7 MB）**。安裝數字用檔案長度加總，另給薄外殼和安裝支援檔數 MiB 的空間。 [官方 Electron ZIP](https://github.com/electron/electron/releases/download/v45.5.0/electron-v45.5.0-win32-x64.zip) · [官方 SHA-256](https://github.com/electron/electron/releases/download/v45.5.0/SHASUMS256.txt)

**壓縮安裝器。** 官方 OpenCode ZIP 內的 `opencode.exe` 約 247.7 MiB，壓縮資料為 119.8 MiB。加上下文實測 Node 的 30.8 MiB，其餘約 119 MiB 的 bundled 檔案假設能壓到原大小的 45–75%，另加 3–12 MiB 的外殼與安裝開銷。這給出共用 WebView2 完整包的約 **205–255 MiB**。薄 Electron 另外以官方 ZIP 的 151.2 MiB 為基準，保留不同壓縮方式約 **140–165 MiB** 的預估空間，合計約 **345–420 MiB**。這是 NSIS、壓縮 MSI 或 Squirrel 完整包採一次壓縮的估算。實際編碼、檔案篩選和安裝器本身會改變結果，本次未建置安裝器。表中亦排除另行隨附的 PowerShell 7 或固定版 WebView2。 [固定版 OpenCode ZIP](https://github.com/anomalyco/opencode/releases/download/v2.3.2/opencode-windows-x64.zip)

**更新增量。** 表內增量指每保留一份新版程式目錄的磁碟用量。下載欄是完整包，維持現行策略時每次更新仍下載完整包。回退時還需要與舊版相配的升級前資料快照。磁碟尖峰要另加下載檔、同時存在的解包／暫存副本與資料快照，依資料量波動。保留一個可回退版本時，經驗證可安全清除更舊版本後，長期程式用量約為兩版。WebView2 本體及其更新暫存由 Windows 共用，表中排除其一次性安裝與佔用。

**內建 Node 的可能節省。** 官方標頭顯示 Electron 45.5.0 內含 Node **24.22.3**，OEP 現行固定 **24.14.1**。官方 Node ZIP 內，OEP 實際取用的 `node.exe` 加授權文件為 **91,586,176 bytes（87.3 MiB）**，ZIP 內的壓縮資料為 **30.8 MiB**。若獨立的 Node CLI 確定全部可替代，薄 Electron 單版可降到約 **725–740 MiB**，完整壓縮包可再少約 **25–35 MiB**。標頭只確認版本和原生擴充 ABI，`node:sqlite`、磁碟相容和工作程序行為要在實際封裝後驗證。 [Electron Node 標頭](https://artifacts.electronjs.org/headers/dist/v45.5.0/node-v45.5.0-headers.tar.gz) · [官方 Node 24.14.1 ZIP](https://nodejs.org/dist/v24.14.1/node-v24.14.1-win-x64.zip)

## 4. 人力、驗收與分期

| 薄 Electron 工作包 | 人日 | 交付或驗收 |
| --- | ---: | --- |
| 兩種外殼的原型與取捨 | 3–5 | Windows x64 真實開窗、配對、背景停止、乾淨機上的語音和 WebView2 可用性初驗。 |
| 啟動、單一實例、生命週期和安全邊界 | 4–7 | 獨立 Node 服務、私有就緒通道、重配對、維護互斥、系統匣退出以及崩潰清理。 |
| 桌面相容 | 3–5 | 權限／語音、外連與登入、預覽、下載、原生選檔焦點。沿用現有選檔器為估算基準。 |
| 打包、簽章、安裝及回退 | 5–8 | 完整清單和發行資料、捷徑、停止、並排版本、維護交易、安全更新管道。 |
| 自動化、故障注入與乾淨 Windows 驗證 | 6–9 | 合成 Chromium／Electron 測試、Job 證據、簽章與變更偵測、升級與中斷回退。 |
| 小範圍試裝及文件 | 2–3 | 安裝與退出說明、維護與回退 Runbook、發行清單和試裝回饋。 |
| **合計** | **23–37** | 一名熟悉 OEP 的工程師，含原型及 QA 工時。 |

同級的共用 WebView2 約 **22–37 人日**，測試範圍相近，主要差異是桌面 host、Runtime 先決條件和版本相容。選 B 約 **33–55 人日**，增加程序重構與 Node、CLI、資料路徑和回退的驗證。Windows 通知另約 **2–4 人日**，接入自動下載更新約另 **8–15 人日**。估算以保留現有 UI 和維護交易為基礎，與簽章憑證申請、裝置政策變更或新語音服務的外部等待時間分開。

1. **原型。** 兩個外殼使用同一個 Node adapter。驗證可以啟動、重新開窗、重配對、退出和回到標準版。乾淨機與受管理裝置先確認離線安裝預期、瀏覽器執行環境、Windows 麥克風，以及站外連結與 OAuth 是否能走系統瀏覽器。以同一合成資料比較套件大小和啟動時間，再決定外殼。
2. **可交付試裝版。** 擴充桌面安全、執行及維護介面，維持既有 Web 發行路徑。先用手動觸發、可回退的升級流程。驗證套件能辨認竄改、能中斷回復、能從舊版升級及回退到對應資料快照，並在真正的 Windows 一般使用者環境試裝。
3. **正式發行。** 設定瀏覽器引擎安全更新責任、簽章金鑰管理與既有備份演練。收到試裝回饋後，再決定桌面通知、選檔重做、Node 精簡或自動下載更新。

最影響時程的是桌面引擎能否重現語音功能、升級能否同時關乾淨桌面和所有服務，以及安全設定能否同時維持 PDF、預覽、OAuth 與下載。先測這幾條路徑，便能在完整封裝前決定是否採共用 WebView2。1.0.11 文件仍列出睡眠／登出排程的待驗項目，桌面版把它們列入 Windows 驗收。 [現行發行檢核](../RELEASE_CHECKLIST.md) · [1.0.11 驗證紀錄](../HANDOFF.md#2026-11-26-1011)

## English technical appendix

### Source baseline and process design

The Windows production entry is `Start-OEP.ps1` → `node.exe --use-system-ca … apps/launcher/src/web.ts` (via `Start-Bundled-OEP.vbs` for the bundled shortcut). The Node launcher imports and starts the adapter in-process. `runtime.ts` owns the gateway relay, knowledge, MCP and OpenCode startup. `supervisor.ts`, `job-object.ts`, and `runtime-job.ps1` launch and supervise the Windows Job worker and OpenCode binary. `browser.ts` uses PowerShell `Start-Process` and a data-root-specific named pipe and request-file mechanism. Desktop mode should replace only the initial UI handoff. Keep the existing default-browser path for the web release and remote MCP OAuth, including the loopback callback, state and PKCE checks. [Launcher](../../apps/launcher/src/web.ts) · [Browser integration](../../apps/launcher/src/browser.ts) · [OAuth callback](../../apps/adapter/src/opencode/mcp-oauth-callback.ts)

For A, use a distinct Node sidecar with a private inherited pipe or equivalent per-user authenticated IPC. The protocol should return typed readiness/failure, authenticated endpoint identity, and narrowly scoped fresh-pair requests with bounded timeouts. Pass the release root explicitly to resolve native and bundled dependencies. Maintain the per-user Windows runtime/maintenance interlock even when Electron arbitrates window focus. Close the adapter and Job gracefully before switching versions. A parent-death signal or separate sidecar supervisor should clean up when the GUI exits abruptly. Test owner-chain failure, children that ignore graceful stop, startup failure before readiness, recovery across service restarts, and simultaneous invocations of legacy and desktop entries. Keep Electron/Chromium outside the existing OpenCode worker Job and verify Job nesting and cleanup under actual endpoint policy.

### Renderer security and integration

- Keep the current random loopback port, exact Host and Origin policy, Fetch Metadata check, POST CSRF check, and one-use pair ticket (120 seconds, fragment handoff). The session cookie is HttpOnly and SameSite=Strict. Bind the window policy to the exact current origin, and enforce navigation/permissions before `loadURL`. Keep upstream OpenCode auth server-side. Pair URLs belong in private runtime messaging, with no command-line arguments, persisted tickets, or logs. [LocalAuth](../../apps/adapter/src/http/auth.ts)
- Use a sandboxed, context-isolated renderer with `nodeIntegration: false`, `webSecurity: true`, DevTools off for production by default, and no production remote-debugging port. Register permission request and check handlers on the dedicated session. Explicitly constrain main-frame navigation, frame navigation where applicable, and auxiliary windows. Block default new windows, and route allowed, explicitly user-initiated top-frame links through a narrow HTTP(S) policy that denies credentials, unsafe schemes and forwarding of local pairing URLs. Apply separate rules to authenticated same-origin downloads and expected PDF/blob handling. Retain existing user confirmations and keep OAuth provider flows in the system browser. [Electron security guidance](https://www.electronjs.org/docs/latest/tutorial/security) · [WebContents](https://www.electronjs.org/docs/latest/api/web-contents)
- Add preload only for features that need it. Expose specific typed calls, validate `senderFrame`, top-level frame status, origin, owning `webContents`, input shape, purpose and cancellation. Keep the file grant and revalidation authority in the adapter, and avoid browser-facing access to raw Node, shell, arbitrary paths, credentials or generic IPC. Audio requests should be user-initiated, from the main frame on the current OEP origin, and audio-only. Confirm `getUserMedia` and actual `SpeechRecognition` separately. Clean up media tracks and retain browser settings behavior on the browser channel. [Electron Session](https://www.electronjs.org/docs/latest/api/session) · [Dictation baseline](UX_DICTATION_REPORT.md)
- Preserve the top-level HTTP CSP, the isolated sanitized `iframe sandbox="" srcdoc` with its nonce-based CSP and no remote resources, and the PDF.js worker-specific policy. Test that denied inline scripts, forms, unsafe navigation and cross-origin fetches stay denied, while existing raster, PDF, source links and artifact downloads still work. The independent Edge CDP search should keep its disposable profile and bounded cleanup outside the OEP renderer. [HTML preview](../../apps/web/src/document-preview.js) · [Edge search runtime](../../apps/launcher/src/edge-cdp.ts)

### Node and packaging compatibility

Observed Electron headers declare Node 24.22.3 and `NODE_MODULE_VERSION=150`. OEP checks Node major 24 and x64, uses source TypeScript with Node runtime behavior, and relies on core `node:sqlite` for production database, FTS5, backup and migration code. An npm native add-on ABI check alone cannot guarantee compatibility for the compiled-in SQLite module. Verify `import 'node:sqlite'`, `DatabaseSync`, FTS5, WAL, read/write of existing databases, migration and snapshot/restore. Verify ESM and TypeScript execution, workers, process signals, and system CA behavior. Compile TS to JS for Electron-hosted paths if runtime loading semantics differ. OEP's current npm list does not explicitly introduce a native Node add-on, while Python bundles native binaries. If future `.node` modules are introduced, inspect Node-API support or rebuild for the Electron ABI, unpack them, and retest the appropriate executable. [Package contract](../../package.json) · [Electron native modules](https://www.electronjs.org/docs/latest/tutorial/using-native-node-modules)

For A, keep full Node in the distribution initially. For B, importing the adapter into main still leaves the `OEP_JOB_NODE` contract in `job-object.ts` and `runtime-job.ps1`, `process.execPath` spawns in `runtime-worker.mjs`, MCP wrappers and `receipt.ts`, and `Node-OEP`/maintenance calls in PowerShell. Electron utility processes can host some JavaScript tasks, subject to differing IPC and lifecycle contracts. `ELECTRON_RUN_AS_NODE` only works if the RunAsNode fuse stays enabled and must be tested under the existing Windows launcher environment and PATH rules. Prefer disabling that fuse for the thin shell when it is unused. Cursor's vendor-owned Node executable is a separate dependency. [Electron fuses](https://www.electronjs.org/docs/latest/tutorial/fuses) · [Utility process API](https://www.electronjs.org/docs/latest/api/utility-process)

Package acquisition and installation should preserve a single source of truth for version switching. `OEP-Maintenance.ps1` currently enumerates `node.exe`/`opencode.exe`, and `OEP-Upgrade.ps1` verifies per-release executable and entry paths before stop. Extend process identity to desktop using the install path, owner and explicit shutdown handshake. Validate the staged release inventory before activation and preserve the journal, prior pointer, replay and rollback. If adopting NSIS, a signed outer bootstrapper can hand off to this per-user flow. An MSI can suit managed deployment if integrated with the same transaction and per-user policy. Squirrel's version directories and delta/full feed add a second installation lifecycle unless specifically integrated. A signed installer and signed manifest/feed use separate trust checks. Pin verification to trusted publisher keys and validate channel/version, forbid silent downgrade, and require the explicit existing rollback path plus corresponding data snapshot. Add an unsigned reproducibility gate and verify signed payloads separately because countersignatures/time stamps affect byte equality. [Current release build](../../scripts/release/build-release.mjs) · [Maintenance](../../scripts/windows/OEP-Maintenance.ps1) · [Upgrade](../../scripts/windows/OEP-Upgrade.ps1)

### Test and source coverage

1. Retain lint, typecheck, unit/contract and Windows integration gates. Keep `test:e2e:web`, `test:e2e:browser`, `test:e2e:windows`, MCP/OAuth, external helper, plugin isolation, Excel/PDF/BI, SSE, Telegram and knowledge gates for the original interfaces. `tests/e2e/chromium.ts` uses a disposable headless Edge/Chrome profile and CDP worker. The Electron desktop gate can either use Playwright's Electron launcher to drive the actual first `BrowserWindow`, or reuse CDP assertions through Electron `webContents.debugger` with a test-only transport. Keep profile roots, credentials, downloads and test results isolated. Capture UI assertions on the paired renderer and use controlled synthetic seams for the OS dialog, permission branches and external browser launches. Run a separate interactive signed-build smoke on a clean Windows VM for real shell, mic, window and taskbar/tray behavior. WebView2 can use its own WebDriver or a test-only CDP target. [Windows CI](../../.github/workflows/windows-ci.yml) · [Chromium harness](../../tests/e2e/chromium.ts) · [Dictation fixtures](../../tests/e2e/dictation-browser.ts)
2. Add a packed-app start/reopen/restart/quit/crash gate with no orphan worker, and assert Web release coexistence, exact loopback authorization, CSP, sandboxing, blocked window/navigation/permission paths, PDF and downloads, explicit external-link dispatch and actual local-reference selection. Retain `test:contract:native:isolation` and verify restricted Job/AppContainer capabilities from the packaged real-resource paths. Validate audio denial, capture and Traditional Chinese transcription separately. [Document preview fixtures](../../tests/e2e/document-previews-browser.ts) · [Isolation gate](../../tests/e2e/isolation-gate.test.ts)
3. Extend `test:install`, `test:backup`, `test:upgrade`, `test:release:bundled`, determinism, secret scan and compliance for the desktop variant. Include a 1.0.11 → desktop upgrade, upgrade interrupted before and after migration, data-and-binary rollback, same-version repair, staged-file tampering, manifest trust failure, shortcut/scheduled task, uninstall preserving data, and clean release-tree checks after Python work. Measure the signed installer, both installed trees, scratch and backup separately in the release VM. [Upgrade and rollback suite](../../tests/e2e/upgrade-rollback.test.ts) · [Windows release checklist](../RELEASE_CHECKLIST.md)

This is a source and artifact assessment. The runtime ZIPs and headers were inspected without launching OEP or any downloaded binary. No OEP tests were run. The requested `docs/REQUIREMENTS.md` is absent at `b56942c`; requirements evidence came from the tracked Phase 3 requirements and core development plan alongside the architecture decisions and release documentation. [Phase 3 requirements](../PHASE3_REQUIREMENTS.md) · [Core plan](../plans/OEP-CORE-DEVELOPMENT-PLAN.md) · [Architecture decisions](../ARCHITECTURE_DECISIONS.md) · [Product decisions](../DECISIONS.md)
