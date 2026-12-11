---
id: delegation-results
title:
  en: "Follow delegation results in a conversation"
  zh-TW: "在對話查看交辦結果"
tags: ["delegation", "specialist", "run record", "subagent", "running", "交辦", "專職", "執行紀錄", "子智能體", "執行中"]
applies-to: ">=1.0.48"
ui-anchors: ["ui:delegation-card", "ui:delegation-cancel", "ui:delegation-run", "ui:delegation-bi"]
ui-paths: [["delegations.view-run"],["delegations.cancel"],["delegations.mark-read"],["delegations.open-review"],["runningBar.details"],["runningBar.stop"],["runningBar.main"]]
---

## en

Look below Main’s message for a delegation result card. Use it to identify the specialist, check progress and unread status, read the summary, or preview and download exported files. Choose **{{path:3}}** to clear the unread marker. If you need to stop an active delegation, choose **{{path:2}}**, confirm and check the updated status.

Choose **{{path:1}}** to see the read-only record alongside the conversation. Check the execution and effects timeline, model, tools, specialist transcript and exported files. Opening a completed record also clears its unread marker.

When a BI delegation says it was submitted for review, choose **{{path:4}}** to inspect the submitted item. If available, download the intake source from the result or run record. A publication notice appears after the review is published.

While anything in the open conversation is still running, a bar right above the message box says how many sub-agents run and names them; those waiting for your confirmation or a permission say so after the name. Hover the names to see the whole list. **{{path:5}}** scrolls to their cards and marks them. **{{path:6}}** asks once, then stops every listed item, as each card's own stop does. A helper waiting for your permission to read a folder outside the project is listed but not stopped: answer it on its card. When only such a wait is left, the stop goes away and **{{path:5}}** takes you to the question. When only the conversation's own turn runs, the bar reads **{{path:7}}** and its stop ends that turn. The bar disappears when the work finishes.

## zh-TW

在主助理訊息下方找交辦結果卡。可查看專職名稱、進度、未讀狀態及摘要，也可預覽或下載匯出檔案。按 **{{path:3}}** 可清除未讀標記。需停止進行中的交辦時，按 **{{path:2}}**、確認並查看更新後的狀態。

按 **{{path:1}}** 可在對話旁開啟唯讀紀錄。查看執行與效果時間線、模型、工具活動、專職對話及匯出檔案。開啟終態紀錄也會清除未讀標記。

BI 交辦顯示已送審時，按 **{{path:4}}** 檢視送審項目。有提供時，可從結果卡或執行紀錄下載收件來源。審核項目發布後會顯示發布通知。

開啟中的對話還有工作在執行時，訊息框正上方會出現一列，顯示正在執行幾個子智能體及其名稱；等待你確認或許可的項目會在名稱後註明。滑鼠停在名稱上可看完整清單。「{{path:5}}」會捲到它們的卡片並標示出來。「{{path:6}}」先確認一次，再停止列出的所有項目，與各卡片的停止相同。等待你許可讀取專案外資料夾的幫手也會列出，但不會被停止，請在它的卡片上回答；只剩這種等待時，停止按鈕會消失，「{{path:5}}」會帶你到那個問題。只有對話本身的回合在執行時，這一列顯示「{{path:7}}」，停止會結束該回合。工作結束後這一列就會消失。
