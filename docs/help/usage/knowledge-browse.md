---
id: knowledge-browse
title:
  en: "Browse a published Knowledge Base and its cards"
  zh-TW: "瀏覽已發布的知識庫與卡片"
tags: ["knowledge base", "overview", "cards", "passage search", "index", "知識庫", "概覽", "卡片", "段落搜尋", "索引"]
applies-to: ">=1.0.48"
ui-anchors: ["ui:feature-knowledge-header", "ui:feature-knowledge-overview", "ui:feature-knowledge-live", "ui:feature-knowledge-advanced", "ui:feature-knowledge-index", "ui:feature-knowledge-sample", "ui:feature-knowledge-cards", "ui:feature-knowledge-search", "ui:feature-knowledge-card"]
ui-paths: [["ui.published-knowledge-base","ui.overview"],["ui.overview","ui.advanced","ui.rebuild-search-index"],["ui.overview","ui.more","ui.load-sample-knowledge-base"],["ui.overview","ui.card-preview"],["ui.overview","ui.passage-search"]]
---

## en

Select a published Knowledge Base in the page header and check its loading and search status. Use the tabs for Overview, Q&A, Quality or Build. In {{path:1}}, check the description, ranking, use cases and developer if supplied. Use Advanced for the identifier, publication, schema and index state. If the index needs maintenance, choose **{{path:2}}**, confirm and check the result. To try the UI with sample data, use **{{path:3}}**. The same menu can remove the sample, and the sample controls let you choose whether models can use it for answers.

In {{path:4}}, filter by name or key, type, category, domain or folder, and sample or regular data. Use the column headings to sort, or page through the results using the displayed count. Select a card to check its fields and their evidence, quotes, status and linked cards. Open its source tab or expand advanced details for identifiers, field changes and publication history.

Use {{path:5}} to find an exact term in source text. Enter the term, search, and open a matching passage to see its location and highlighted text.

**Import a snapshot or subscribe** is at the top of Overview. Opening it puts you on the source type. In **Import a snapshot or subscribe**, choose **OEP Knowledge Service**, enter the server address, choose **Connect with my Marketplace account**, and select a knowledge base and one branch. If OEP is not signed in to the Marketplace, it opens the Marketplace sign-in and continues afterwards. **Live knowledge subscriptions** shows the connection state, the last successful update and its commit. Search and assistants with access use the newly verified edition as soon as it is installed. OEP catches up after a disconnect and keeps the previous verified edition available while offline or if verification fails. OEP renews its access with your Marketplace sign-in. If that sign-in has ended, choose **Sign in with your Marketplace account** on the subscription. A disabled Marketplace account cannot use the service. Choose a file, folder, SharePoint or Git repository to import a snapshot on demand.

## zh-TW

在頁首選擇已發布的知識庫，查看載入及可搜尋狀態。可切換概覽、問答、品質與建置。在 {{path:1}} 查看已提供的描述、排名、使用案例與開發者。在「進階」可查看識別碼、發布版本、結構版本和索引狀態。要維護索引時，按 **{{path:2}}**、確認並查看結果。要用範例資料試用介面，可用 **{{path:3}}**。同一選單可移除範例，並可在範例控制項選擇是否讓模型用它作答。

在 {{path:4}} 依名稱或識別鍵、類型、分類、領域或資料夾，以及範例或一般資料篩選。可用欄標題排序，依筆數翻頁。選擇卡片可檢查欄位、出處、引文、狀態及關聯卡片。可開啟來源分頁，或展開進階資料查看識別資訊、欄位變更及發布紀錄。

使用 {{path:5}} 查找來源文字。輸入搜尋詞並搜尋，再開啟符合的段落查看位置及醒目提示。

**匯入快照或訂閱** 位於概覽最上方，展開後會直接停在來源類型。在 **匯入快照或訂閱** 選擇 **OEP 知識庫服務**，輸入伺服器位址並按 **以我的市集帳號連線**，再選擇一個知識庫與分支。尚未登入市集時，OEP 會先開啟市集登入，完成後自動繼續。**即時知識庫訂閱** 會顯示連線狀態、上次成功更新的時間及提交。新版驗證並安裝後，搜尋和已有存取權的助理即可使用。重新連線後 OEP 會補查更新。離線或驗證失敗時，仍可繼續使用上次驗證的版本。OEP 會用你的市集登入自動續用存取權。若市集登入已結束，請在訂閱項目按 **以市集帳號重新登入**。市集帳號停用後無法使用此服務。檔案、資料夾、SharePoint 與 Git 儲存庫可按需匯入快照。
