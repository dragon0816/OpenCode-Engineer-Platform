# OEP 交接

更新 2026-12-17（Asia/Taipei），分支 `t3/kb-pipeline-review-fixes`（從 `t3/kb-pipeline` `cd155e5` 開出，因為
`t3/kb-pipeline` 已在另一個 worktree 使用中；未 push、未合併到 main）。舊內容見 `git log -p docs/HANDOFF.md`。

## 目前目標

新的「知識庫」應用程式（`oep.knowledge` 1.0.0，目標 OEP 1.0.66）在 S14 之後收到 Gemini 程式碼審查的 10 項意見。
本分支逐項查證、修正並補測試，然後合併兩條已審查的修正分支（升級停止卡住、KB server 長路徑）。
設計：`docs/design/KNOWLEDGE_PIPELINE_APP.md`、`docs/design/KNOWLEDGE_PIPELINE_PAGE.md`。

## 已完成

- 10 項審查意見全部處理，每項都有回歸測試；決策與理由見 `docs/DECISIONS.md`「2026-12-17 · Knowledge pipeline:
  review fixes」，清單見 `docs/TASKS.md` 同名段落。
- 合併 `t3/upgrade-stop-fix`（`c11a5ab`）與 `t3/kb-server-update-ref-fix`（`492ebba`），文件兩邊內容都保留。
- 驗證（每項用全新的短 `OEP_DATA_DIR`，位於 `%TEMP%`）：lint、typecheck、scan 0 筆；`test:app:knowledge` 175/175；
  `test:e2e:knowledge-page` 16/16；`test:e2e:knowledge-pipeline` 4/4；`npm test` 1,651 項（1,646 過、5 略過、0 失敗）；
  `build:release` 通過；`test:install` 2/2；`test:upgrade` 9/9。（同一台電腦上另一個 session 執行 OEP 1.0.64 桌面版時，
  升級測試會因「偵測到正在執行的 OEP」拒絕執行；等它關閉後重跑通過。）

## 未完成與風險

- 需要擁有者決定：所有外部幫手（含聊天）共用的工作副本只接受 `[a-z0-9._-]` 檔名；幫手若寫出 `筆記.md` 這類檔名，
  整次執行會失敗並回報 `stop-unverified`。知識庫應用程式要求 `<id>.md`，實務上不受影響；本分支未修改。
- OEP 資料夾路徑很長時 Git 會失敗（S14 已知；本次 132 字元的測試路徑重現，51 字元正常）。
- 測試需要 `OEP_PYTHON` 指向裝有 `tests/oracles/requirements.txt` 套件（pypdf、pypdfium2 等）的 Python；
  `.phase0/assets`、`.phase0/source`、`.phase0/kb-assets` 是 git 忽略的測試資產，需從其他 worktree 複製。
- 外部 SDK patch 未變；套用時另見 `C:/Users/OpenLab/Documents/OEP-ops/sdk-patches/1.4.0/NOTES.md`（加入 `documents.ocr`）。
- 實地測試項目（沿用 S14）：Claude Code／Codex 幫手真實執行。

## 建議下一步

1. 擁有者審查 `t3/kb-pipeline-review-fixes`（含 `t3/kb-pipeline` 全部內容），決定是否合併到 main。
2. 決定是否放寬外部幫手工作副本的檔名規則（影響聊天幫手，需另開分支）。
3. 套用外部 SDK patch（含 NOTES.md），再進入 1.0.66 發行流程。
