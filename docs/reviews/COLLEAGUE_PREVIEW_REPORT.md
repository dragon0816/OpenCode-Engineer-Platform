# OEP 1.0.0-preview 驗證報告

候選分支 `release/colleague-preview`，套件原始碼 `2bb99de3483b998a848cfd1ac12b33a242b577ef`，基底 `ed8f737`。

## 發行檔

| 檔案 | SHA-256 |
| --- | --- |
| `dist/OEP-1.0.0-windows-x64-bundled.zip` | `9e6b155995531845c6e113a42854f6a4af048f07bf42d996666e35de0261a0fa` |
| `dist/OEP-1.0.0-windows-x64.zip` | `689f0c849c4e5d3c6a48e2ffea9bdef6dc920dcfa702806f23f998796238f60d` |
| `dist/plugins/BI-Knowledge.oepplugin` | `2cc73e3680d6b5a7bffb82ea141756d144810738c7a3b4d86f0339ee318250f0` |

同事使用 bundled ZIP 內的 `Install OEP.cmd`。包內附 BI Knowledge 1.2.1、兩份指南、五張合成樣張及 Windows 先決條件檢查指令。兩份指南及發行說明的八個相對連結均指向包內檔案。

## 測試環境

- 在 Windows 11 x64 一般使用者身分下執行，從主工作區複製固定的 `.phase0/assets` 和 `.phase0/source`。執行 `npm ci` 並為本工作區啟用 Phase 0 hooks。
- 每個 gate 有新的暫存 `OEP_DATA_DIR`。測試程序使用 `oep-verify-venv` 的 Python。bundled 安裝及啟動測試另外清除程序的 Python 和 PowerShell 7 設定，限制 PATH 並隔離系統 PowerShell 7 路徑。
- Gateway、Telegram 與使用者憑證使用合成資料。發行掃描使用合成的 Windows User scope 值及原有掃描規則。安裝測試將捷徑寫入暫存資料夾。瀏覽器啟動交接由測試接收。

## 修正與斷言

- 套件安裝的第一輪驗證重現了 Windows PowerShell 5.1 的路徑長度上限。縮短同磁碟的安裝暫存目錄名稱後，完整 bundled 安裝、啟動與解除安裝重測通過。
- bundled CMD 的新增測試將程序逾時從 120 秒調整為 240 秒。實際暫存安裝約需 116 秒，包含發行內容驗證及複製後的驗證。退出碼、捷徑、資料保留及 Python 路徑斷言均保留。
- 保留原有斷言。調整測試 fixture 明確宣告 synthetic Gateway 憑證狀態，讓靜態檢查辨識翻譯鍵，並修正繁中「關於」頁中的英文用語。

## 依序執行的驗證

完整輸出保存在本工作區的 `.phase0/colleague-final-gates`。

| 指令 | 退出碼 | 秒數 | 結果 |
| --- | ---: | ---: | --- |
| `npm run lint` | 0 | 1.84 | 檢查 420 個原始碼及設定檔 |
| `npm run typecheck` | 0 | 7.53 | TypeScript 通過 |
| `npm test` | 0 | 52.31 | 128 通過，0 失敗，0 跳過 |
| `npm run build:release -- 1.0.0` | 0 | 24.58 | 標準 ZIP 建置與掃描通過 |
| `npm run build:release -- 1.0.0 --bundled` | 0 | 30.89 | bundled ZIP 建置與掃描通過 |
| `npm run build:plugin:bi` | 0 | 2.37 | BI Knowledge 1.2.1 |
| `npm run test:e2e:browser` 第一次 | 0 | 270.29 | 繁中與英文，0 孤兒程序 |
| `npm run test:e2e:browser` 第二次 | 0 | 254.10 | 繁中與英文，0 孤兒程序 |
| `npm run test:release:determinism` 標準 | 0 | 55.84 | 兩次 ZIP 完全相同 |
| `npm run test:release:determinism` bundled | 0 | 63.72 | 兩次 ZIP 完全相同，套件內 Python 通過 PDFium 渲染測試 |
| `npm run test:release:bundled` | 0 | 226.16 | 2 通過，0 失敗，0 跳過。合成 Excel 連續 5 次通過，每次驗證 13 格 |
| `npm run scan` | 0 | 1.94 | 掃描 971 個檔案，0 命中 |

Chromium 以合成 Gateway 覆蓋拒絕存取、無法連線、HTTP/HTTPS、稍後設定、模型選擇與預覽選項跨重啟保存。

bundled 測試執行 ZIP 預演、解壓後的 `Install OEP.cmd`、重裝、捷徑建立及移除、解除安裝預演與保留資料的解除安裝。啟動測試確認採用套件內的 Python，並成功載入 openpyxl、pypdf、pypdfium2。

一般使用者權限的先決條件檢查回報 Windows 11 專業版組建 26200，Edge 和 WebView2 可用，Windows OCR 語言為 `en-GB`、`en-US`、`zh-Hant-TW`。合成 Gateway 連接埠可達，帶秘密標記的無效輸入遭拒，輸出未包含該標記。

## 待驗證

審查者保留 `test:install`、`test:upgrade`、`test:backup`、`test:e2e:web` 與 `test:e2e:excel`。擁有者負責週三乾淨電腦驗收、公司 Gateway 與 Telegram 實際連線，以及週四交付決定。 [發行清單](../RELEASE_CHECKLIST.md)
