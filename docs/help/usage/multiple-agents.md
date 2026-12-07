---
id: multiple-agents
title:
  en: "Use multiple assistants with different models"
  zh-TW: "使用不同模型的多個智能體與交辦"
tags: ["multiple agents","different models","delegation","small program","project","Claude Code","Codex","Cursor","多智能體","多個智能體","不同模型","小程式","交辦","協作"]
applies-to: ">=1.0.44"
ui-paths: [["project.sidebar","project.new"],["ui.settings","providers.title"],["ui.assistant-settings","agents.tab-model"],["ui.settings","channels.title","delegations.budgets"],["agents.allow-delegation"],["agents.receive-delegation"],["project.changes","project.apply"],["ui.assistant-settings","agents.tab-trigger","agents.orchestrate-project"]]
---

## en

1. Open **{{path:1}}** and create a project for a small program. In **{{path:2}}**, configure Gateway models. When external helpers are enabled in preview settings, install or detect and sign in to Claude Code, Codex or Cursor Agent there.
2. In each assistant's **{{path:3}}**, choose a Gateway model or the ready helper as the model source. A helper uses its CLI account and its own model selection. When you send a message to a helper from a project chat, OEP gives it a working copy of the whole bound project folder, subject to the usual file exclusions and size limits. Give the project writer the implementation, then give a differently configured assistant the test or review in its own conversation. Some assistants bound to the same folder have read-only access. Review and use **{{path:7}}** on a proposal if you have write access.
3. For automatic delegation, enable **{{path:5}}** for Main and **{{path:6}}** for the target. Ask Main to hand off a bounded task. A specialist does not delegate again. External delegation requires owner confirmation of the outbound task and files, then operates on a copy. In **{{path:4}}**, Standard reserves up to three delegations per message, each with ten model requests and thirty tool calls. A Gateway delegation has a five-minute execution budget and the standard queue wait is ten minutes. External helpers can run until they finish or are stopped. Different model sources do not remove writer serialization.
4. An assistant bound to a project folder can also delegate inside that project. This is on by default and can be turned off in **{{path:8}}**. Ask it, for example, to open a Codex sub agent for a task. If it cannot delegate, it says why and how to fix it: orchestration is off, the conversation runs on an external helper (switch the model back to LLM Gateway), the helper is not installed, signed in or enabled in **{{path:2}}**, or the folder is read-only.

## zh-TW

1. 從「{{path:1}}」建立小程式專案。在「{{path:2}}」設定 Gateway 模型。開啟外部幫手預覽功能後，可在這裡安裝或偵測並登入 Claude Code、Codex 或 Cursor Agent。
2. 在各智能體的「{{path:3}}」選擇 Gateway 模型，或選已就緒的外部幫手當模型來源。外部幫手使用自己 CLI 的帳號與模型設定。在專案對話中傳送訊息給外部幫手時，OEP 會提供整個綁定專案資料夾的工作副本，並依既有規則排除部分檔案及限制大小。讓有寫入權限的專案智能體實作，再另開不同模型的智能體對話做測試或審查。同一資料夾中的部分智能體只有讀取權限。有寫入權限時可審閱提案後用「{{path:7}}」套用。
3. 欲自動交辦，為主智能體開啟「{{path:5}}」，並為目標開啟「{{path:6}}」。請主智能體交辦範圍明確的小任務。專職智能體不能再交辦。外部交辦須先由擁有者確認送出的任務與檔案，幫手處理的是副本。「{{path:4}}」的標準方案每則訊息最多三次交辦，每次預留十次模型請求和三十次工具呼叫。Gateway 交辦執行額度為五分鐘，標準排隊期限十分鐘。外部幫手執行到自行結束或被停止。不同模型仍受同一專案寫入鎖約束。
4. 綁定專案資料夾的智能體也能在該專案內交辦，預設開啟，可在「{{path:8}}」關閉。例如請它開一個 Codex sub agent 處理任務。無法交辦時，它會說明原因與解法：協調已關閉、這個對話使用外部幫手（請把模型切回 LLM Gateway）、幫手未在「{{path:2}}」安裝、登入或啟用，或資料夾是唯讀。
