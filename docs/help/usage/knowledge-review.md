---
id: knowledge-review
title:
  en: "Review and publish BI and Wiki drafts"
  zh-TW: "審核與發布 BI、Wiki 草稿"
tags: ["review", "evidence", "publish", "revision", "審核", "證據", "發布", "修訂"]
applies-to: ">=1.0.48"
ui-anchors: ["ui:feature-review-list", "ui:feature-review-comparison", "ui:feature-review-editor", "ui:feature-review-actions", "ui:feature-preview-close"]
ui-paths: [["ui.review","ui.pending"],["ui.review","ui.review-history"],["ui.review","ui.import-jobs"],["ui.close-details"]]
---

## en

Open {{path:1}} to review a BI card or Wiki article draft. Refresh the list if needed. It shows items awaiting review and approved items awaiting publication. Use {{path:2}} for past decisions and {{path:3}} to find an import job by identifier or run it if that action is available.

Select an item to open its Details. Compare versions, read the change summary and check quotes at their source locations. For supported drafts, use draft Q&A or search to inspect the proposed content. Open Advanced to see the review identifier, previous and published versions, and draft JSON. Save revisions while the item is editable. Other states show the draft read-only.

Choose the applicable decision after checking evidence. Approve or reject the item, or discard an article draft when offered. Publish after approval using the separate Publish action and check the resulting status. For a knowledge base kept on an OEP Knowledge Service, Publish also saves, commits and pushes the edition to the service, as in the Knowledge Base Application, and the line under the version says whether the push worked; choose Retry push after a network or sign-in problem (topic `knowledge-build`). For published items, More may offer restoring an earlier version or reactivating a version.

Use the tab’s close button to close a single preview or **{{path:4}}** to close the panel. On a narrow screen, use the return button. Arrow keys switch detail tabs, and Esc closes the panel and returns focus.

## zh-TW

到 {{path:1}} 審查 BI 卡片或 Wiki 文章草稿。視需要重新整理清單。清單會列出待審核與已核准待發布項目。用 {{path:2}} 查看歷史決定，用 {{path:3}} 依代號查看匯入工作，或在有可用動作時立即執行。

選擇項目以開啟附加資料。比對版本、閱讀變更摘要，並在來源位置核對引文。若草稿提供問答或搜尋，可用來檢查提案內容。展開「進階」查看審核代號、前一版本、發布版本與草稿 JSON。只有可編輯狀態可儲存修訂，其他狀態的草稿為唯讀。

核對證據後做出適用的決定。可核准或拒絕，有提供捨棄動作時也可捨棄文章草稿。核准後另按「發布」並檢查結果。知識庫放在 OEP 知識庫服務時，「發布」也會像知識庫應用程式一樣儲存、提交並推送到服務，版本下方的一行會說明推送是否成功；網路或登入問題排除後，請按「重試推送」（說明主題 `knowledge-build`）。依發布項目的狀態，「更多」可能提供回復前一版本或重新啟用。

可用分頁的關閉按鈕關閉單一預覽，或按 **{{path:4}}** 關閉整區。窄版可使用返回按鈕。方向鍵可切換附加資料分頁，Esc 會關閉附加資料並還原焦點。
