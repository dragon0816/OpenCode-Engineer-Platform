# OEP 交接

更新 2026-12-09（Asia/Taipei），T3 Code 重新啟動前。舊內容見 `git log -p docs/HANDOFF.md`。

## 目前目標

外掛（Claude Code 格式，依智能體啟用）計畫，見 `docs/design/PROPOSAL_APPLICATIONS_AND_PLUGINS.md` 及 `docs/DECISIONS.md` 2026-12-08 起的外掛條目。擁有者決定：外掛的子智能體要能在 Gateway、Codex、Claude Code 上用；Cursor 的外掛用法與 Claude Code 相同（2026-12-09）。

## 已完成（本機 `main` `098a79d`，未 push）

- 第 1 階段改名（應用程式 `.oepapp`）、第 2 階段安裝核心、第 3 階段 Gateway 啟用、第 3b 階段 Gateway 子智能體 `oep_run_plugin_agent`（含審查修正：只在 Gateway 執行、遮蔽、預設工具縮減、77 秒內回傳）、第 4 階段 Claude Code 幫手原生 `--plugin-dir`。
- 合併後在 main 驗證：lint、typecheck、scan（2083 檔 0 命中）、build 通過；`test:e2e:agent-plugins` 68/68。完整 `npm test` 由實作方回報 1230 中 1229 過、1 略過（未在 main 重跑）。

## 進行中

- **第 5 階段 Codex 幫手外掛**：委派實作中，分支 `t3/phase-5-codex-plugins`，worktree `C:/Users/OpenLab/.t3/worktrees/OpenCode-Engineer-Platform/t3-fdc6b7ea-886af4ff6dba853b`。T3 Code 重啟可能中斷它：先看該分支的 commit 與 worktree 未提交改動，再決定接續或重派。範圍：Skill、MCP（沿用 `scripts/windows/plugin-mcp-launcher.mjs` 與信任檢查，不寫真實 `~/.codex`）、指令展開、外掛智能體用 `-c agents.*` 或 Skill 退路、hooks 不執行、設定頁顯示模式。完成後先由獨立代理審查，再合併。

## 未完成與已知問題

- **Cursor 外掛實機測試**：在 TP401555（Windows 帳號 Chi_L）做了一半，結果見 `docs/TASKS.md` 最後的 Cursor 項目。Cursor 2026.12.01 有 `--plugin-dir`；所有提示都卡在該帳號月用量上限。測試腳本在 TP401555 的 `%TEMP%\oep-cursor-probe`。openlab01 的 OpenLab 帳號沒有登入 Cursor。T3 Code 連結 TP401555 失敗（「not as a T3 Code environment this version understands」），推測要兩台 T3 Code 同版並重啟。
- `test:e2e:delegation` 的 Telegram 委派測試在 main 原本就失敗（原因已記入 TASKS）。
- 實機驗收 Run A／Run B 等下一版安裝檔重跑；其他待辦見 `docs/TASKS.md`。

## 建議下一步

1. 檢查第 5 階段 Codex 分支狀態，接續或重派。
2. 完成後獨立審查 → 修正 → 合併到本機 main → 重跑 lint/typecheck/scan/build/`test:e2e:agent-plugins`/`test:e2e:external-helpers`。
3. 接著做 Cursor 幫手外掛（沿用第 4、5 階段），等 Cursor 帳號有用量後在 TP401555 重跑測試腳本。
4. 之後：第 6 階段（市集來源、Codex 轉換）、第 1b/1c 階段、應用程式公告後半。

## 限制

不 push；不用 `--no-verify`；不碰 `%LOCALAPPDATA%\Programs\OEP`、`%LOCALAPPDATA%\OEP`、`%LOCALAPPDATA%\oep-gateway`、`C:\OEPKB`、真實認證管理員項目、port 8776、真實 `~/.claude`；repo 公開，只用合成資料。
