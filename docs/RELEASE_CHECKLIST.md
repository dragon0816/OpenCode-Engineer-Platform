
# Release candidate checklist

## 同事預覽版 1.0.1-preview

- [ ] 依序執行 lint、typecheck、npm test、Chromium、plugins、capabilities、compliance、標準 ZIP、bundled ZIP、兩種 ZIP 的 determinism 與 scan。每次執行使用新的暫存資料根。測試程序使用驗證用 Python 環境。保留實際輸出和 SHA-256。
- [ ] 以 `npm run build:release -- 1.0.1` 和 `npm run build:release -- 1.0.1 --bundled` 建置。建置腳本會將三段數字版本 `1.0.x` 自動標為 `colleague-preview` 頻道，介面顯示 `1.0.1-preview`。交付 bundled ZIP、可信的 SHA-256 核對值與快速開始指南。應用程式、完整指南及發行說明均在 ZIP 內。 [快速開始](guides/OEP_Quick_Start.md) · [發行說明](releases/1.0.1-preview.md)
- [ ] 週三在乾淨 Windows 11 x64 電腦核對 ZIP 後，以一般權限執行 `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\windows\Check-OEP-Prereqs.ps1`。核對磁碟空間、Edge／WebView2、OCR 語言及公司 Gateway 連接埠。
- [ ] 在同一台乾淨電腦核對 ZIP 雜湊、解壓、雙擊 **Install OEP.cmd**。確認桌面和開始功能表捷徑、公司 Gateway 設定、選模型、對話及本機附檔。確認工作流預設啟用且可匯入名片與 NCC 工作流，另三個預覽開關預設關閉。確認升級保留已儲存的選項，並核對所需的 BI 應用程式、OCR、知識庫及 Telegram。
- [ ] 停止服務，用開始功能表的 **Uninstall OEP** 確認程式與捷徑移除、資料保留。審查者另跑 install、upgrade、backup、web、Excel 與 bundled release gate。以上完成後由擁有者確認週四交付。

## 桌面版（Electron）

- [ ] `npm run build:desktop -- <版本>`，保留 `*.build.json` 的大小與雜湊。`OEP_TEST_DESKTOP=1 npm run test:release:determinism` 兩次建置 ZIP 相同。
- [ ] `npm run test:desktop`；設定 `OEP_REQUIRE_DESKTOP_E2E=1`、`OEP_TEST_DESKTOP_RELEASE=<desktop ZIP>`、`OEP_TEST_BROWSER_RELEASE=<較舊版本的 standard 或 bundled 瀏覽器 ZIP>`，執行 `npm run test:e2e:desktop`。每次使用新的 `OEP_DATA_DIR`，確認 5 個測試全部通過、0 個跳過。
- [ ] 正式對外前設定 `OEP_SIGN_COMMAND` 以公司 Authenticode 憑證簽署 `OEP.exe` 與 `setup.exe`，用 `Get-AuthenticodeSignature` 核對。未簽署的內部版需在指南說明 SmartScreen 的「其他資訊 → 仍要執行」。
- [ ] 乾淨 Windows 11 實機：執行 setup.exe、首次開啟、關閉視窗後由系統匣重開、「停止服務並結束」、第二次開啟聚焦既有視窗、應用程式「從檔案安裝」的原生選檔視窗、實體麥克風收音、預設瀏覽器開啟外部連結、登入自動啟動（`--background`）、Windows 設定 → 應用程式的解除安裝。
- [ ] 從 1.0.15 瀏覽器版實機升級到桌面版：資料、設定、應用程式與 Telegram 保留；失敗自動回退；`Rollback-OEP.ps1` 回到瀏覽器版捷徑。

## Technical Lead

- [ ] Verify lint, typecheck, unit, contract, ingest, knowledge, Telegram, compliance, install, backup, upgrade, rollback, and both determinism gates on the candidate source.
- [ ] Verify the bundled install after `Start-OEP.ps1` and XLSX/PDF worker runs. Check the full release manifest and confirm the version directory has no Python bytecode or cache directories. In the upgrade suite, verify that 1.0.10-style caches are cleaned from the previous version and that unexpected files still fail verification.
- [ ] Verify the GitHub Windows CI run and the uploaded ZIP, SBOM and SHA256SUMS. Check both variants against their recorded hashes and confirm a zero-hit release scan.
- [ ] Run the synthetic web, Chromium, SOP-to-Excel and knowledge flows. Confirm baseline Recall@5 of 24/24.
- [ ] Confirm the owner has signed off on remaining gates and merge through `npm run merge-check`.
- [ ] Run the [live acceptance suite](validation/live-acceptance.md) (A1–A7) on the company test PC with the release setup file before handing the build to the owner, and record the results in HANDOFF.

## Owner

- [ ] Approve redistribution terms, embedded runtime terms and AEP provenance. Review every exception in the license allowlist. [License review](validation/p5-license-review.md) · [Allowlist](../config/license-allowlist.json)
- [ ] Run the clean-VM exercise for both variants. Verify the per-user Start menu and desktop shortcuts and scheduled task during actual logon. [Clean-VM runbook](validation/p5-clean-vm-runbook.md)
- [ ] Validate real Gateway and Telegram separately using owner-managed credentials. Exercise real credential rebinding after restore without recording values.
- [ ] Exercise backup and restore in the owner environment. Record RPO ≤24 hours and RTO ≤30 minutes with reconciliation evidence.
- [ ] Record the disposition of O-3b and every other unverified gate before calling the release candidate ready.
