---
id: workflows
title:
  en: "Find and run Workflows from Capabilities"
  zh-TW: "從能力頁尋找與執行 Workflow"
tags: ["workflow", "run form", "definition", "工作流程", "執行表單", "定義"]
applies-to: ">=1.0.48"
ui-anchors: ["ui:capabilities-workflows"]
ui-paths: [["applications.capabilities","capabilities.workflows"],["capabilities.workflows","capabilities.add"],["capabilities.import-workflow"]]
---

## en

Open {{path:1}} to find a Workflow. Browse the groups or narrow the list with search and the status filter. Open a Workflow to inspect its inputs. Before running it, fill out the fields in its form and supply any required files. Expand the advanced definition when you need to inspect how the Workflow is configured.

An installed Workflow card has two buttons. **Run** opens the run form: the run parameters come first, then the assistant and the **Run** button. Settings the Workflow needs before it can run are shown above the form with a short note; otherwise they stay under **Settings**. **View** shows the description, the steps and capabilities the Workflow uses, its version and source, and **Workflow settings** with **Save settings**; its **Run** button switches to the run form. A draft card keeps **Review draft**.

OEP remembers the run parameters you entered for each Workflow in this browser and fills them in next time. Fields whose name or label looks like a secret (password, token, key, credential and similar), values that look like a credential (a URL with a user name, password or token in it, or a common access-token format), file and folder choices, and the preview-only switch are not remembered. The remembered values are kept in this browser profile and are not cleared when you sign out, so anyone using the same Windows account and browser sees them; on a shared PC, avoid entering private values or clear the browser's site data for OEP. **Save settings** saves the Workflow settings, remembers the run parameters and says what it saved ("Saved: …"). A field the Workflow marks optional or gives a default can be left empty; so can the report week of the SDE weekly reports, which defaults to the current week. A description alone does not make a required field optional.

When the SDE weekly report (v1) saves an Outlook draft, the mail starts with the number of tickets for each team member, largest first. Below it, the left chart is a pie of tickets by instrument with each instrument's count and share; the right chart, **Split per team member**, has one bar per member, split by instrument in the pie's colours, with the counts in the bar and each member's total at its end. A ticket that names several instruments counts once for each, and a ticket with no instrument or no assignee is counted as **Unassigned**. The numbers are ticket counts, not hours. A member name the chart cannot draw (for example one with Chinese characters) appears in the chart as #1, #2 and so on, with the full name written under the chart.

Every assistant on the LLM Gateway, including the main assistant, can run every installed Workflow in chat by default, so **Allow this assistant to run the Workflow in chat** starts checked. Clear it to turn the Workflow off for one assistant. Assistants on an external CLI helper (Claude Code, Codex, Cursor and others) still need the box checked. Runs that change something still show a preview and wait for your approval.

Use {{path:2}} to add a Workflow. Choose **{{path:3}}** when you have a Workflow to import, or select the option that matches the source you are starting from.

## zh-TW

到 {{path:1}} 尋找工作流程。可依分組瀏覽，或以搜尋及狀態篩選縮小範圍。開啟工作流程查看輸入欄位，執行前依表單填寫資料及附上必要檔案。需要檢查工作流程設定時，展開進階定義。

已安裝的工作流程卡片有兩個按鈕。**執行** 開啟執行表單：先是執行參數，接著是智能體與 **執行** 按鈕。執行前必須先填的設定會連同簡短說明顯示在表單上方，其他設定收在 **設定** 底下。**檢視** 顯示說明、工作流程使用的步驟與能力、版本與來源，以及 **工作流程設定** 與 **儲存設定**；按其中的 **執行** 可切換到執行表單。草稿卡片仍是 **檢閱草稿**。

OEP 會在這個瀏覽器中記住你為每個工作流程輸入的執行參數，下次自動帶入。名稱或標籤看起來像密碼、權杖、金鑰或憑證的欄位，看起來像憑證的值（含使用者名稱、密碼或權杖的網址，或常見的存取權杖格式），檔案與資料夾選擇，以及「只試跑」開關不會被記住。記住的值存在這個瀏覽器設定檔中，登出也不會清除，使用同一個 Windows 帳號與瀏覽器的人都看得到；在共用電腦上請避免輸入私人資料，或清除瀏覽器中 OEP 的網站資料。**儲存設定** 會儲存工作流程設定、記住執行參數，並顯示儲存了哪些欄位（「已儲存：…」）。工作流程標為選填或有預設值的欄位可以不填；SDE 週報的報告週次也可以留空，會使用本週。只有說明文字不會讓必填欄位變成選填。

SDE 週報（v1）儲存 Outlook 草稿時，信件開頭先列出每位成員的 ticket 數，由多到少。下方左邊是依儀器分的圓餅圖，列出每種儀器的數量與比例；右邊的 **Split per team member** 每位成員一條橫條，依儀器分段、顏色與圓餅圖相同，段內標數量，條尾標該成員的總數。一張 ticket 列了多種儀器時，每種各算一次；沒有儀器或沒有指派人的 ticket 計為 **Unassigned**。這些數字是 ticket 數，不是工時。圖中無法顯示的成員名稱（例如中文名字）會以 #1、#2 等代號顯示，完整名稱寫在圖下方。

所有使用 LLM Gateway 的智能體（包括主智能體）預設都可在對話中執行所有已安裝的工作流程，所以 **允許此智能體在對話中執行工作流程** 一開始就已勾選；取消勾選即可為該智能體關閉。使用外部 CLI 幫手（Claude Code、Codex、Cursor 等）的智能體仍需勾選才能使用。會變更資料的執行仍會先試跑並等你核准。

使用 {{path:2}} 新增工作流程。已有工作流程可供匯入時，選擇 **{{path:3}}**。也可依手邊的來源選擇其他新增方式。
