# OEP 交接

更新 2026-12-17（Asia/Taipei），分支 `t3/kb-pipeline`（未 push、未合併到 main）。舊內容見 `git log -p docs/HANDOFF.md`。

## 目前目標

新的「知識庫」應用程式（`oep.knowledge` 1.0.0，目標 OEP 1.0.66）的 S14：把四條分支（core A、core B、app A、app B）合併、
讓頁面／工作程序／核心的呼叫格式一致、在真實核心上做端到端測試、把 Knowledge-Base 1.2.x 與 BI 1.9.8 標為「舊版」、
準備外部 SDK 的 1.4.0 契約修改。設計：`docs/design/KNOWLEDGE_PIPELINE_APP.md`、`docs/design/KNOWLEDGE_PIPELINE_PAGE.md`。

## 已完成（全部已驗證）

- 合併與契約對齊：決策見 `docs/DECISIONS.md`「2026-12-17 · Knowledge pipeline S14」。
- 端到端測試 `npm run test:e2e:knowledge-pipeline`（4 項，需要 `OEP_PYTHON` 指向有 pypdfium2 的 Python）。
  它找到並修好 6 個真實問題（建立時沒送 KB id、發佈沒送 expectedHead、進度回報違反核心規則、長路徑讓卡片被略過、
  頁面路由拒絕 camelCase 方法名稱、服務清單讀錯欄位），每個都有單元或契約測試。
- 「舊版」標籤：Knowledge-Base 1.2.x 與 BI 1.9.8。
- SDK 契約 1.4.0：本 repo 的 contract.json、SDK 預覽與測試已更新；外部 SDK repo 的修改是兩個本機 patch
  （暫存資料夾 `scratchpad/0001-…patch`、`0002-…patch`，以及同處的本機 clone 分支 `oep-contract-1.4.0`），未 push。
  暫存資料夾可能被清掉；需要時可依 `docs/DECISIONS.md` 的 S14 條目與該 patch 內的 `docs/host-contract-1.4.0.md` 重做。
- 驗證：所有閘門通過，數字見 `docs/TASKS.md`「Knowledge pipeline S14」（`npm test` 1,625 項：1,620 過、5 略過、0 失敗；
  install 2/2、upgrade 9/9 用本機建置的 release zip）。

## 未完成與風險

- 實地測試：Claude Code／Codex 協助者執行與應用程式工具（沒有真實帳號，只有單元測試）。
- 實地測試：OEP 資料夾路徑很長時 Git 會出現 `'$GIT_DIR' too big`（110 字元的測試路徑出現過；一般安裝路徑短得多）。
- 測試資產 `.phase0/assets`、`.phase0/source`、`.phase0/kb-assets` 是 git 忽略的檔案，需從其他 worktree 複製。
- 舊的已知問題：KB server `update-ref` 歷史測試偶發失敗（main 上也有），本次未處理。

## 建議下一步

1. 擁有者審查 `t3/kb-pipeline`，決定是否合併到 main。
2. 套用外部 SDK patch（先補上 1.2.0／1.3.0，見 patch 內說明），再做 manifest／schema 的 agentTools 部分。
3. 實地測試上述兩項，然後進入 1.0.66 發行流程（版號規則見 DECISIONS）。
