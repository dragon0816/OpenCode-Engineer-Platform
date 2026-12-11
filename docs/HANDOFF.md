# OEP 交接

更新 2026-12-11（Asia/Taipei），本機 `main`（`1.0.60 integration` 之後，尚未 push；`origin/main` 仍在 `3fd7981`）。舊內容見 `git log -p docs/HANDOFF.md`。

## 目前目標

擁有者 2026-12-11 決定：OEP 1.0.60 是一次合併發行，內容為 main 上已有的 Teams 修正、下列已審查分支，以及接著要實作的「自帶畫面的應用程式」（self-contained Applications）。版號一旦離開建置電腦就不再重建（DECISIONS 2026-12-11「Never rebuild a shipped version number」）。

## 已完成

- 8 個分支以 `git merge --no-ff` 依序合併到本機 main：api-wait-for-pairing、codex-workspace-routing、kb-server-connection-settings-2、workflow-run-panel-fixes、sales-interview-bot、chat-message-cards、marketplace-client-v2、application-self-contained-ui-design。合併 commit、衝突處理與後續修正見 `docs/TASKS.md`「2026-12-11 · 1.0.60 integration」。
- 自帶畫面應用程式的設計（`docs/design/APPLICATION_SELF_CONTAINED_UI.md`）：擁有者接受 §8 全部 6 項建議，所有版號提前一版（§8.1；DECISIONS 2026-12-11「Self-contained Applications: owner answers…」）。建置引擎 ID 限制在 1.0.60 保留；舊版建置頁保留到 1.0.60 與 1.0.61，1.0.62 移除。
- 驗證（main `147d077`）：lint、typecheck、scan（0 命中）、`test:knowledge` 49/49、`test:e2e:teams` 32/32，以及這些分支動到的瀏覽器測試全部通過；細節見 TASKS。

## 未完成與已知問題

- **需要擁有者決定**：`npm test` 仍有 2 項失敗（`agent-ledger`、`plugin-events`），在 `t3/workflow-run-panel-fixes` 分支本身就失敗。原因是「Gateway 智能體預設可用所有已安裝工作流程」與舊測試的期待衝突：移除後重新安裝的工作流程會再度對 main 開放；應用程式事件觸發的工作流程不需明確授權即可執行。需決定預設授權是否適用這兩種情況，再改程式或改測試期待。
- 新的偶發失敗：`tests/e2e/kb-sources.test.ts` 市集登入並推送受管知識庫的測試（en，第 521 行逾時），合併後 5 次失敗 2 次，`12f0a2e` 上 3 次全過；KB 分支改過這段流程。
- 偶發：`test:e2e:agent-plugins-large` 130 MB 外掛記憶體檢查，在市集分支本身也偶發。
- main 原本就失敗：`test:telegram` 8/9。`t3/green-gates` 正在修 composer-assistant-settings、web-browser 第 423 行、doctor-self-service 與 busy-notice；完整 `test:e2e:browser` 未跑。
- 市集 v2 用戶端尚未對真正的 AEP 測試伺服器聯測（只對合成市集）。
- `docs/releases/1.0.60.md` 是只有 Teams 的草稿，刻意未提交。
- 未合併：`t3/conversation-running-bar*`（等擁有者確認）、`t3/green-gates`（審查中）。

## 建議下一步

1. 請擁有者決定上面的預設授權問題，修正後讓 `npm test` 全過。
2. 調查 kb-sources 市集登入測試的偶發逾時。
3. 依設計 §7 實作自帶畫面應用程式（第 0 階段 spike 起），併入 1.0.60。
4. 合併 `t3/green-gates`（審查通過後），跑完整發行關卡（含 install／upgrade），再寫完整的 1.0.60 發行說明。

## 限制

不 push 到 main（除非擁有者明確指示）；不用 `--no-verify`；不碰 `%LOCALAPPDATA%\Programs\OEP`、`%LOCALAPPDATA%\OEP`、`%LOCALAPPDATA%\oep-gateway`、`C:\OEPKB`、真實認證管理員項目、port 8776、真實 Telegram bot、真實 `~/.claude`／`~/.codex`；repo 公開，只用合成資料，不寫機器名、帳號或使用者路徑。測試時取消 `ELECTRON_RUN_AS_NODE`，`OEP_DATA_DIR` 設為 `%TEMP%` 下新的資料夾。提交時逐一指定檔案，不要整個資料夾 `git add`（`docs/releases/1.0.60.md` 不可提交）。
