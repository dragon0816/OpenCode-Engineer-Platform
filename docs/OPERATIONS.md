# Windows 發行包

這是開發中的 Windows 11 x64 單使用者發行包。ZIP 未簽署，Windows SmartScreen 可能顯示警告。請先從交付者取得可信的 SHA-256，再比對 `SHA256SUMS` 與下載的檔案。發行包內的清單記錄各檔案的大小和 SHA-256，清單本身由 ZIP 的 SHA-256 涵蓋。

## 準備環境

同事預覽版請使用 bundled ZIP。核對 SHA-256 後解壓，雙擊 **Install OEP.cmd**，再從桌面或開始功能表開啟 **OEP**。安裝、啟動及解除安裝使用 Windows 內建的 Windows PowerShell 5.1，並自動選用套件中的 Node.js 和 Python。 [同事安裝與使用指南](guides/OEP_Colleague_Guide.md)

標準 ZIP 需要官方的 Windows x64 Node.js 24、Python 3.12 和下列 Python 套件。Node.js 可解壓官方 ZIP 到自己的目錄並加入使用者 PATH。Python 可選擇僅為目前使用者安裝。升級、回退和備份仍使用 PowerShell 7。

在下載目錄執行下列命令。路徑含空格時請保留引號。

```powershell
Get-FileHash -Algorithm SHA256 -LiteralPath .\OEP-0.0.0-windows-x64.zip
```

比對完成後解壓，再從解壓後的目錄準備 Excel 所需的 Python 套件。

```powershell
python -m venv "$env:LOCALAPPDATA\Programs\OEP-Python"
& "$env:LOCALAPPDATA\Programs\OEP-Python\Scripts\python.exe" -m pip install --require-hashes -r tests/oracles/requirements.txt
$env:OEP_PYTHON = "$env:LOCALAPPDATA\Programs\OEP-Python\Scripts\python.exe"
& .\scripts\windows\Start-OEP.ps1
```

O-3b **WAIVED by owner – not tested**。在使用者於實際環境驗證前，OEP 對跨 Windows 睡眠或登出的排程正確性無保證。D06 的登入常駐、登出暫停、睡眠恢復對帳、24 小時補跑、RPO ≤24 小時與 RTO ≤30 分鐘均為 **UNVERIFIED**。


## 安裝與開啟

1. 標準 ZIP 請準備官方 Node.js 24 x64 和 Python 3.12 x64。新開 Windows PowerShell 視窗以讀取 PATH 的更新。 [Node.js 24](https://nodejs.org/dist/latest-v24.x/) [Python 3.12](https://www.python.org/downloads/windows/)
2. 核對 ZIP 的 SHA-256，將 ZIP 與 SHA256SUMS 放在同一資料夾。核對成功後，在檔案總管開啟 ZIP 的「內容」。若有「解除封鎖」選項，勾選並套用，再解壓一份以取得指令。標準 ZIP 請依前一節準備 Python 套件。如果使用虛擬環境，請將 OEP_PYTHON 存到 Windows 的使用者環境變數中，讓開始功能表也能找到同一個 Python。
3. 在解壓後的目錄執行以下命令。可加上 -DesktopShortcut 建立桌面捷徑，加上 -AutoStart 在登入時執行使用者排程。從開始功能表選擇 OEP。

~~~powershell
Set-ExecutionPolicy -Scope Process -ExecutionPolicy RemoteSigned
.\scripts\windows\Install-OEP.ps1 -Source 'C:\下載\OEP-0.0.0-windows-x64.zip'
~~~

程式位於 %LOCALAPPDATA%\Programs\OEP\<版本>。current.json 記錄啟用版本、安裝時間和清單雜湊。安裝紀錄放在程式目錄，讓資料目錄保有原樣。傳入已解壓的發行資料夾時，請在資料夾旁保留原 ZIP 和 SHA256SUMS。須指定 -AllowDowngrade 才能安裝較低版本。

## 配對另一個測試瀏覽器

啟動 OEP 後，以相同的 Windows 使用者身分開啟 PowerShell，在已安裝的版本目錄執行下列指令。

```powershell
.\scripts\windows\Get-OEPPairUrl.ps1
```

在 120 秒內用測試瀏覽器開啟指令輸出的網址。每個網址只能配對一次，取得的權限等同於以同一個 Windows 使用者身分啟動 OEP。請勿將網址寫入共用記錄。若使用自訂資料目錄，請以 `-DataRoot` 指定執行中 OEP 的資料目錄，或將 `OEP_DATA_DIR` 設為相同路徑。

指令會在資料目錄的 `web` 資料夾送出 `open-<uuid>.request`，其中的 JSON 欄位 `pairUrlFile` 指定輸出位置。輸出檔名須為 `oep-pair-<uuid>.txt`，並直接存放在執行中啟動器所使用的暫存目錄。該暫存目錄須位於其 Windows 使用者設定檔內。啟動器建立僅供目前使用者存取的檔案，指令讀取後會刪除檔案。若檔案未被讀取，執行中的啟動器會在配對網址到期時刪除檔案。

## 停止與解除安裝

瀏覽器版請開啟「設定 → 執行環境」，按「停止服務」並確認。桌面版請在系統匣選「結束 OEP」。關閉瀏覽器分頁後，服務仍可能執行。若顯示「偵測到正在執行的 OEP 或 OpenCode。請先停止服務。」請到正在執行的 OEP 停止它，再重試。

從開始功能表開啟 **Uninstall OEP** 可解除安裝並保留資料。也可從解壓後的發行資料夾執行 Uninstall-OEP.ps1。-Version 移除單一版本，-All 移除全部版本。移除啟用版本時一併移除捷徑和排程。確定永久刪除資料才傳入 -RemoveData -ConfirmRemoveData "DELETE OEP DATA"。

## 備份、回復與憑證

- 先停止 OEP，維護完成後再啟動。Backup-OEP.ps1 預設在「文件」中的 OEP-Backups 建立備份資料夾。可用 -Destination 指定完整路徑。-KeepLast 14 保留最近 14 份由本工具建立且通過清單驗證的備份。
- 建議每天在使用者仍登入且 OEP 已關閉時備份。從安裝版本的 scripts\windows 內執行 Register-BackupTask.ps1 -At '20:00' 可登記每日排程。OEP 還在執行時，備份會拒絕開始。可在工作排程器檢查結果，並確認最新備份資料夾已建立。
- 執行 Restore-OEP.ps1 -Backup '備份資料夾完整路徑'。若顯示「資料目錄已有檔案」，請改用空目錄，或在確認要取代時加上 -Force -ConfirmReplaceData "REPLACE OEP DATA"。強制回復先在旁邊的 oep-safety-backups 目錄留一份備份，並保留重新命名的原資料目錄。
- 顯示「回復比對通過」後，執行 Check-OEP-Credentials.ps1 查看各項認證的設定狀態。需要補設時，請透過 OEP 的 Gateway 設定與各功能的設定方式重新輸入。備份只記錄所需的認證名稱，不讀取金鑰或其他認證值。請把備份放在只有自己有權讀取的位置。
- 如果回復中斷，保持 OEP 關閉，檢查資料目錄旁的 oep-restore-original 和 oep-restore-staging 目錄。若原資料目錄消失，將 oep-restore-original 改回原本的名稱，再重新執行回復。遇到「檔案大小或 SHA-256 不符。」時請改用完整備份。

## 資料位置與預演

資料預設位於 %LOCALAPPDATA%\OEP，web 下包含知識庫、Web 設定、Telegram 資料庫及執行紀錄，web\profile 保存 OpenCode 設定與工作階段。資料根及 `web/` 下的 `runs.sqlite`、`web.sqlite`、`telegram-chat.sqlite`、`knowledge.sqlite`、`telegram.sqlite`，以及 `web/profile/data/opencode/opencode.db` 使用 SQLite 線上備份。知識庫的 blob、審核來源及發布資料隨快照保存。其他檔案按原始內容複製並比對大小與 SHA-256，包括瀏覽器 profile 或舊測試資料下的 SQLite 檔案。備份略過執行暫存、已知資料庫的 SQLite 日誌檔、auth.json 和 maintenance.log。

升級、回退、備份及回復指令需 PowerShell 7。安裝與解除安裝可在 Windows PowerShell 5.1 下用 -WhatIf 預演。以 ZIP 為來源時，預演和正式安裝都核對項目路徑及發行清單，若同目錄有 SHA256SUMS 則一併核對 ZIP 雜湊。用 -InstallRoot 和 -DataRoot 指定完整測試路徑，或用 OEP_DATA_DIR 指定資料目錄。當 OEP_MAINTENANCE_TEST 為 1，腳本會拒絕與預設安裝或資料目錄重疊的測試路徑，並略過真實捷徑及排程。

## 升級與回退

使用一般使用者權限開啟 PowerShell 7。在新版發行資料夾執行下列命令。ZIP 旁須放同一批次的 `SHA256SUMS`。也可將 `-Source` 指向已解壓的完整發行資料夾。若安裝時指定過 `-InstallRoot` 或 `-DataRoot`，兩個命令都使用原來的完整路徑。

```powershell
pwsh -NoProfile -File .\scripts\windows\Upgrade-OEP.ps1 -Source .\OEP-1.2.0-windows-x64.zip -WhatIf
pwsh -NoProfile -File .\scripts\windows\Upgrade-OEP.ps1 -Source .\OEP-1.2.0-windows-x64.zip
pwsh -NoProfile -File .\scripts\windows\Rollback-OEP.ps1 -WhatIf
pwsh -NoProfile -File .\scripts\windows\Rollback-OEP.ps1
```

請依實際版本調整 ZIP 檔名，並將發行的 `SHA256SUMS` 放在同一資料夾。升級前先核對 ZIP 的 SHA-256，再解壓縮並核對檔案清單及大小。已安裝的版本和發行清單雜湊相同時，重複執行會直接完成。要修復時，使用原版 ZIP 並加上 `-Repair`（也接受舊的 `-AllowSameVersion`），僅替換缺少或內容不符的檔案。預演驗證輸入及顯示操作目標。升級會檢查程式路徑，要求這一套的啟動器正常停止，並保留舊版資料夾。看見「偵測到其他 OpenCode。請先停止該服務。」時，請確認該服務可以停止，再從原本的介面停止。尚未支援升級停止要求的舊版，請先在網頁停止服務。

安裝根目錄中的 `upgrade.journal.json` 記錄前後版本、資料根目錄、`upgrade-backups` 內的備份位置與清單 SHA-256，以及已遷移資料庫的前後 `user_version` 和筆數。成功訊息為「已升級至 <版本>。資料比對通過。」。失敗訊息格式為「【相對路徑】失敗的檢查」，可在主控台、維護日誌 `maintenance.log` 及已可寫入的升級紀錄 `failures` 欄位查看。`【.】` 表示檢查整個根目錄。外部套件及備份的檔案路徑以套件或備份根目錄為基準。

### 升級失敗後的復原

1. 若操作中斷或自動回退未完成，保持 OEP 關閉並使用原本的安裝和資料根路徑執行 `Rollback-OEP.ps1`。等到顯示「已回退至 <版本>。資料比對通過。」或「已完成回退，無需再回退。」再啟動原版本或重試升級。
2. 回退會驗證備份、回復資料及 profile，並把目前版本和捷徑切回原版本。未完成的升級若曾建立目標版本目錄，回退會在確認清單與目錄歸屬後移除該目錄。若找不到原備份或它已移到其他位置，以 `-Backup <備份的完整路徑>` 提供原備份。若升級紀錄遺失，備份的版本必須仍安裝在同一根目錄。
3. 若升級指出既有的非目前版本目錄與套件不符，先從 `current.json` 確認目前版本，再檢查開始功能表、桌面捷徑及工作排程器是否有指向該版本的項目。可改用與既有目錄相符的發行套件，或將確認未使用的非目前版本目錄移出安裝根目錄，保留其內容後重跑新版升級命令。

若回退因失敗版本目錄的檔案已變更而停在清理階段，依第 3 步確認並移出該目錄後，重跑回退命令。

回退會留下完整的 `oep-restore-original-*` 資料目錄。安裝根目錄內的 `rollback-*.json` 按資料庫及表格列出新增或變更的待處理工作列雜湊。雜湊可用報告中的欄位順序與保留資料對應。回退恢復備份當時的收件、寄件、通知及 BI 工作狀態，請先以保留的原資料核對已發送及待確認工作，再決定是否重做。

新版可開啟並前向遷移舊資料。升級保留既有列、修訂雜湊與引用。內建歷史遷移可加入已知的空表或新增欄位，既有欄位內容必須相符。含版本防護的舊版開啟超出支援的資料庫版本時會顯示「資料庫版本比程式新。請使用新版程式或先回退資料。」。請使用回退命令成套回復程式及資料。發現「ZIP 的 SHA-256 與 SHA256SUMS 不符。」或「備份清單與升級紀錄不符。」時，請取得正確的發行檔案或原備份再重試。

## 測試資料隔離

每次執行 `npm run test:*` 或直接執行端對端測試前，請為該命令建立新的暫存資料夾，並將其完整路徑設定為程序層級的 `OEP_DATA_DIR`。守衛會拒絕未設定的路徑、預設的 `%LOCALAPPDATA%\OEP` 及其子目錄，也會檢查目錄連結的實際位置。`npm test` 的單元及合約測試使用測試程式自行建立的暫存夾，不需設定 `OEP_DATA_DIR`。

會執行應用程式工作程序（例如 BI 知識庫或知識庫（多來源）的轉換）的端對端測試，需要能建立 Windows AppContainer 與 Job 的一般使用者工作階段，以及 `.phase0` 內的 Python 執行環境。無法建立時，轉換會以 `isolation-unavailable` 結束。`test:e2e:kb-inbox` 會先啟動一個簡單的隔離工作程序檢查，失敗時立即說明原因（`tests/e2e/worker-isolation.ts`），不會等到逾時。

`test:upgrade` 包含從模型清單資料表加入前的 WebStore schema 進行的遷移及比對。固定 SQL fixture 取代原本的資料種子步驟，沿用同一輪安裝與回退。單獨執行的跨 schema 合約測試約需 0.32 秒。

## Phase 5D Windows packages

- Choose `OEP-<version>-windows-x64.zip` if Node.js 24 x64 and Python 3.12 with the hash-locked oracle requirements are installed.
- Choose `OEP-<version>-windows-x64-bundled.zip` to use the Node.js and Python runtimes and document libraries inside the version directory. Install, start, uninstall, and the Windows Job supervisor use Windows PowerShell 5.1. Use PowerShell 7 for backup, restore, upgrade, and rollback.
- Verify the ZIP with the accompanying `SHA256SUMS`. The root of each ZIP contains `sbom.cdx.json`, `THIRD_PARTY_LICENSES.md` and `NOTICE`. Their hashes are in `config/release.manifest.json`.
- Windows CI runs synthetic unit, contract, ingestion, knowledge, Telegram, compliance, determinism and maintenance checks. The first GitHub run is **UNVERIFIED**. Run the Chromium suites manually on a Windows machine with Edge or Chrome. Real Gateway, real Telegram and clean-VM gates are manual.

## Desktop application (Electron)

- Build with `npm run build:desktop -- <version>`. It writes:
  - `dist/OEP-<version>-windows-x64-desktop-setup.exe` verifies the embedded release ZIP against the published SHA-256 before extracting it. If the installed version and manifest hash match, setup reuses the installed files and can configure the gateway again. Use `/REPAIR` for selective repair and add `/S` for silent mode. Upgrades and repairs require PowerShell 7. If setup stopped a running OEP, it reopens the app through Windows Explorer. The final log line includes the per-run log path, `%TEMP%\OEP-setup-<version>-<run>.log`.
  - `dist/OEP-<version>-windows-x64-desktop.zip` is the portable copy (run `OEP.exe`) and the source for `Upgrade-OEP.ps1 -Source`. To install from the extracted folder using `Install OEP.cmd`, keep the original ZIP and its `SHA256SUMS` beside the extracted folder.
  - `dist/OEP-<version>-windows-x64-desktop.build.json`: sizes, hashes and the release manifest hash. `SHA256SUMS` lists both files.
  - The build runs `setup.exe /EXTRACT=<folder>` and checks every extracted file against `config/release.manifest.json`.
- Downloads are pinned in `config/runtime.pin.json` and cached in `dist/.cache` by SHA-256: Electron (also checked against Electron's `SHASUMS256.txt`), Python, the wheels, OpenCode and NSIS.
- Signing: set `OEP_SIGN_COMMAND` to a command line containing `{file}`, for example `signtool sign /fd sha256 /tr <time stamp URL> /td sha256 /sha1 <certificate thumbprint> {file}`. It signs `OEP.exe` before the manifest records hashes and signs `setup.exe` last. Without it the build is unsigned and reproducible; Windows SmartScreen then warns when a downloaded `setup.exe` starts ("More info → Run anyway"). Signing gives the publisher name, but SmartScreen reputation still has to build up for a new certificate or file.
- Installed layout: `%LOCALAPPDATA%\Programs\OEP\<version>\OEP.exe` with Electron's runtime files, `resources\app` (the shell), and the usual `apps`, `scripts`, `vendor\opencode`, `vendor\python` and slim `node_modules`. There is no `vendor\node`: `OEP.exe` runs Node scripts with `ELECTRON_RUN_AS_NODE=1`.
- Data stays in `%LOCALAPPDATA%\OEP`, shared with the browser flavor. Chromium's profile and the service log are in `%LOCALAPPDATA%\OEP.desktop` (`logs\service.log`), outside backups.
- Start menu, desktop shortcut and logon task open `OEP.exe "--data-root=<data>"`; the logon task adds `--background`. Windows Settings > Apps lists OEP; Uninstall runs `Uninstall-OEP.ps1 -All`, which keeps data and removes `OEP.desktop`.
- Stop: close the window to keep OEP running; choose Quit OEP (「結束 OEP」) from the tray to stop it. Upgrade and rollback stop a running desktop app themselves and wait for its window to close.
- Tests: `npm run test:desktop` (shell, IPC, packaging units). `OEP_TEST_DESKTOP_RELEASE=<desktop ZIP> npm run test:e2e:desktop` launches the packaged app against isolated data and a synthetic Gateway; with `OEP_TEST_BROWSER_RELEASE=<older bundled ZIP>` it also upgrades an isolated browser-flavor install to the desktop flavor and rolls back. `OEP_TEST_DESKTOP=1 npm run test:release:determinism` builds the desktop ZIP twice.
- Never start a packaged `OEP.exe` for testing without `--data-root` or `OEP_DATA_DIR` pointing at a temporary folder: by default it uses the real `%LOCALAPPDATA%\OEP`.
