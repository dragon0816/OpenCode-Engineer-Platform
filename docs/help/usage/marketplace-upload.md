---
id: marketplace-upload
title:
  en: "Upload a plugin, Skill package, Application, MCP server or Workflow to Marketplace"
  zh-TW: "把外掛、技能套件、應用程式、MCP 伺服器或工作流程上傳到市集"
tags: ["marketplace upload","upload package","plugin upload","skill package","resume upload","virus scan","review","stop offering","市集上傳","上傳到市集","上傳套件","外掛上傳","技能套件","續傳","掃毒","審核","停止提供"]
applies-to: ">=1.0.61"
ui-paths: [["share.upload-to-marketplace"],["share.mcp-share-bundle"],["share.choose-package-file"],["share.declaration-side-effects"],["share.declaration-data-scope"],["share.uploads"],["share.upload.pause"],["share.upload.resume"],["share.upload.cancel"],["applications.capabilities","share.title","share.submissions"],["share.deprecate"]]
---

## en

Sign in and link the device first. On a card in Capabilities (a plugin, Skill, Application, MCP server or Workflow), choose **{{path:1}}**: OEP opens the Marketplace page with that item selected. For an MCP server you choose whether to share only its settings or **{{path:2}}**; with the program, everything in the chosen folder is packed into a plugin, but keys and passwords never are: each person enters their own. You can also **{{path:3}}** on the Marketplace page. An Application can be up to 16 MiB; a plugin up to the size the Marketplace announces.
Describe in plain words **{{path:4}}** and **{{path:5}}**, preview the submission and send it. The file is sent in pieces and each piece is checked, so a dropped network or a restart of OEP does not start it over: **{{path:6}}** shows the progress, and the upload continues by itself when the Marketplace can be reached again. Use **{{path:7}}**, **{{path:8}}** or **{{path:9}}** as needed; cancelling makes the Marketplace delete what it received.
Before review the Marketplace checks the file: what it contains, how many programs and hooks it has, whether it holds keys or passwords, and a virus scan. If the Marketplace has no virus scanner set up, the page says so and an administrator checks the file by hand. A plugin or Application is then reviewed by an administrator other than you. Follow the result, and the reviewer's note if it was refused, in **{{path:10}}**. For an approved item you can choose **{{path:11}}** with a reason: the version leaves the catalog and new installs stop, but installed copies keep working and people who already installed it can download it again to repair a PC.

## zh-TW

先登入並連結本機。在「能力」頁的卡片上（外掛、Skill、應用程式、MCP 伺服器或工作流程）按「{{path:1}}」，OEP 會打開市集頁並選好該項目。MCP 伺服器可以選只分享設定，或「{{path:2}}」；連同程式時，所選資料夾裡的內容會打包成外掛，但密鑰和密碼一律不會放進去，每個人自己填。也可以在市集頁「{{path:3}}」。應用程式最大 16 MiB；外掛以市集公告的上限為準。
用一般用語填寫「{{path:4}}」和「{{path:5}}」，預覽提交內容後送出。檔案會分段傳送、每段都會核對，所以網路中斷或 OEP 重新啟動都不必從頭來：「{{path:6}}」會顯示進度，連得上市集後會自動接著傳。需要時可按「{{path:7}}」、「{{path:8}}」或「{{path:9}}」；取消後市集會刪除已收到的部分。
送審前市集會先檢查檔案：內容有哪些、有幾個程式和掛鉤（hook，在特定時機自動執行的程式）、是否夾帶密鑰或密碼，並掃毒。若市集沒有設定掃毒程式，畫面會註明，改由管理員人工檢查。外掛與應用程式接著由你以外的另一位管理員審核。到「{{path:10}}」追蹤結果；被退回時可看到審核者的說明。已核准的項目可以按「{{path:11}}」並寫下原因：該版本會從目錄移除、不能再新安裝，但已安裝的仍可使用，已安裝過的人也仍可重新下載來修復電腦。
