---
id: knowledge-build
title:
  en: "Build BI cards or Wiki articles from a source"
  zh-TW: "從來源建立 BI 卡片或 Wiki 文章"
tags: ["knowledge build", "BI cards", "Wiki", "draft", "proposal", "草稿", "建置", "卡片", "提案"]
applies-to: ">=1.0.48"
ui-anchors: ["ui:feature-build-source", "ui:feature-build-format", "ui:feature-build-card", "ui:feature-build-submit"]
ui-paths: [["ui.knowledge-base","ui.build"],["ui.build","ui.advanced"],["review.submit-for-review"]]
---

## en

Use {{path:1}} to turn source material into a draft BI card or Wiki article. Enter or select the Knowledge Base identifier, load an existing base if needed, and select a file or paste text. Load the source into the draft. Open source text in Details to select a quote without changing the source.

In the relevant source section under {{path:2}}, use the schema version and required fields when setting up a schema and draft template. If you already have candidate JSON, use the JSON review submission where available. For BI card changes, add or select a card, choose the applicable action, and fill the title and fields. Attach a quote by adopting the selected source text.

Choose **{{path:3}}** and check the status before opening the submitted draft. When you need a model proposal, supply instructions and use the proposal action. Inspect the proposal tab in Details before using its contents.

For a Git knowledge base with an SSH remote, OEP uses keys loaded in `ssh-agent` only. Windows disables the OpenSSH Authentication Agent service by default. Open PowerShell as an administrator and run `Set-Service ssh-agent -StartupType Automatic`, then `Start-Service ssh-agent`. In your regular PowerShell session, run `ssh-add` followed by the path to your private key. Verify the remote server's fingerprint and save its host key in your user `.ssh/known_hosts` file before connecting from OEP. Choose **Stop** while a Git operation is running to cancel it. [Microsoft OpenSSH setup](https://learn.microsoft.com/en-us/windows-server/administration/openssh/openssh_keymanagement)

For a knowledge folder shared across computers, OEP gives a write lock from another computer 24 hours before it can be recovered automatically. To clear an abandoned lock sooner, make sure no computer is saving to that folder and wait for OneDrive to finish syncing. Delete the `.oep-write` directory in the knowledge folder, allow the deletion to sync, then retry the save.

To convert documents with your own script in the Knowledge Base Application, open the conversion settings and choose **Download template ZIP**. Rename the Skill in `SKILL.md`, change `convert(kind, data, projection)` in `convert.py`, then choose **Import conversion Skill ZIP**. The script runs in the Application's sandbox with no network access. Importing selects the Skill; choose **Save conversion defaults** to apply it to the knowledge base, or select it for one conversion. If the script fails, the conversion checks show the error type, its message and the line in your files. An imported Skill belongs to the knowledge base it was imported into; share it as a ZIP. To write or revise the script by chat, open the domain project (**Project ▾** at the end of the view tab row, then **Open in OEP project**): it holds `conversion/SKILL.md` and `conversion/convert.py`, seeded from the selected Skill or the template. Ask the project assistant to change them, then choose **Apply project changes** in the same menu. OEP imports the files with the same checks as a ZIP and makes the Skill this domain's conversion default. **Resync project from current BI settings** writes OEP's current Skill back to the project after you review the changes.

To extract with your own AI agent provider, set **Extraction method** to **Assistant extraction** in the extraction settings and choose a Claude Code, Codex or Cursor agent. It is chosen separately from the conversion assistant. The note under the form names the provider that receives the converted text, the fields and the extraction Skill; the original file is not sent. Each assistant run covers up to 12 chunks, and every value still needs a verbatim quote from its segment, exactly as with the Gateway. A run that fails or returns an unusable result is retried once; running the stage again repeats only the chunk groups that did not finish. Stop cancels the running assistant. The assistant uses your own sign-in and subscription, not the Gateway budget.

In the Knowledge Base Application, the page starts with one header line: **Knowledge source type**, **Knowledge base** and **Knowledge-base domain** on the left, and the connection state, **⚙** and **Collapse** on the right. **Collapse** folds the three choices into one line that names them; **Expand** shows them again, and the page remembers the choice. Below are the view tabs, the stages as one row of chips (number, name and state) with **Run automatically**, and one thin progress line that appears only when there is something to report. The block scrolls with the page and never covers it. To create or connect a knowledge base, choose the type there; the source fields for that type are at the top of stage 1 **Data input**.

The Knowledge Server connection is a setting of the whole page: choose **⚙** at the right end of the header line. Next to it OEP shows **Connected** and the server address, or **Not connected**. In the ⚙ panel, enter the server address from the service operator and choose **Connect with my Marketplace account**. When OEP has no saved connection (for example after a sign-in that did not finish), the field shows the address you used last. While OEP is not connected, stage 1 for **OEP Knowledge Service** shows one line with a button that opens ⚙. If OEP is not signed in to the Marketplace, it opens the Marketplace sign-in and continues afterwards. There is no token or code to enter. Use the address exactly as the operator gives it: OEP signs in for that address only, and the server refuses another name for itself. OEP renews its access every two hours or so by itself, so long jobs keep running. On the first connection OEP trusts the server's certificate and shows its SHA-256 fingerprint; compare it with the one from the operator. If the certificate changes later (for example after the operator runs `kb-server cert renew`), OEP stops and shows the new fingerprint and the one it trusted until then. After the operator confirms the new fingerprint, choose **Trust the new certificate**; on the builder page OEP asks once more in its own dialog, which names the server and both fingerprints and has **Cancel** selected. The **Import a snapshot or subscribe** form under Capabilities → Knowledge shows the same fingerprints and button. OEP displays the service ID and keeps its short-lived access token in Windows Credential Manager. Choose **Initialize repository** to start a BI knowledge base or **Clone repository** to select an existing BI knowledge base and branch. If the connection fails, the ⚙ panel says why and names the address, port and step OEP tried: nothing listening at that address (the server answers only on the network address chosen when it was installed), a timeout (network, firewall or wrong address), a certificate problem or changed certificate, a name that cannot be found, a refused or expired sign-in, or the Marketplace sign-in step (the Marketplace cannot be reached, or OEP is not signed in to it). Other errors include the server's own reply.

The repository and branch list also lets you create a branch from an existing one. When the knowledge base is kept on an OEP Knowledge Service, **Publish** also updates the service: OEP saves the reviewed edition to the source, commits it with the message `Publish v<number> of <knowledge base>` and pushes it to the knowledge base's current branch. The Publish stage then says, for example, **Published v1 and pushed it to the knowledge server (branch main, commit abc1234).** The edition stays published even when the push does not succeed, and OEP never overwrites the server or discards your changes:

- If someone else pushed to the branch first, choose **Pull** in **Authoring source** (or **Merge remote branch** and **Commit** when both sides have new commits), then **Push**.
- If OEP is not connected, your sign-in has expired or the network is down, sign in or reconnect and choose **Retry push**. It continues from the step that failed; an edition already committed is not committed again.
- If the working copy has other uncommitted changes, a merge is in progress or the working copy is not on a branch, OEP stops before committing and says why. Sort it out in **Authoring source** and finish with the buttons there.

For a plain Git knowledge base, the Publish stage says that the edition is not pushed yet. Save the reviewed edition to the source, enter a commit message, then choose **Commit** and **Push**; these buttons are also available for an OEP Knowledge Service. Use **Pull** to retrieve changes on your current branch. Local and synced folders work as before.

To create a knowledge base, fill in the stage 1 fields and choose **Create this knowledge base** (the menu entry **Build a knowledge base** only opens this page). The new knowledge base is then selected under **Knowledge base**. When you switch the source type and come back, the page returns to the knowledge base you chose last for that type; a type without one shows a template instead of an unrelated knowledge base. For a knowledge base kept on an OEP Knowledge Service, **Authoring source** offers **Create service branch** next to the local **Create and switch**: choose the service branch to start from, name the new branch and choose **Create branch**. The working copy on this computer does not switch. In the **Clone repository** form, **Knowledge bases on the service** starts on the selected knowledge base, not on the first one listed.

Stage 3 **Benchmark** always asks the default model, or the model chosen in its settings; **Use the model to help with conversion** only covers model-assisted conversion (the conversion agent and image recognition). Extraction, the benchmark and **Ask AI to fix** send the converted text or the relevant passages to the configured Gateway model, as the note under the form says. Without benchmark questions the stage shows **Skipped** and checks no answer, and it does not stop **Submit for review**. In stage 2, **Ask AI to fix** gives the AI the card's own passage and the passages of the source that mention the card, its value or its rule, so a correct sentence later in a long source can be found. The summary under stage 2 counts cards, as review shows them; a card that needs attention is submitted only once it is fixed. Right after **Submit for review**, **Open review** and the Publish stage show the new review.

## zh-TW

使用 {{path:1}} 將來源整理成 BI 卡片或 Wiki 文章草稿。輸入或選擇知識庫代號，視需要載入既有知識庫，並選檔或貼上文字。將來源載入草稿。可在附加資料開啟唯讀來源，選取引用文字。

要在知識庫應用程式用自己的指令碼轉換文件，請開啟轉換設定並按 **下載範本 ZIP**。在 `SKILL.md` 改名，修改 `convert.py` 的 `convert(kind, data, projection)`，再按 **匯入轉換技能 ZIP**。指令碼在應用程式的沙箱中執行，無法連網。匯入只會選取該技能；按 **儲存轉換預設值** 才會套用到此知識庫，也可只在單次轉換選擇。指令碼失敗時，轉換檢查會顯示錯誤類型、訊息及您檔案中的行號。匯入的技能只屬於匯入時的知識庫，可用 ZIP 分享。要透過對話撰寫或修改指令碼，請開啟領域專案（按檢視分頁列最右邊的 **專案 ▾**，再按 **在 OEP 專案中開啟**）：專案內有 `conversion/SKILL.md` 與 `conversion/convert.py`，內容取自目前選擇的技能或範本。請專案助理修改後，在同一個選單按 **套用專案變更**。OEP 會以與 ZIP 相同的檢查匯入這兩個檔案，並設為此領域的轉換預設值。按 **以目前 BI 設定重新同步專案** 並確認變更後，OEP 會把目前的技能寫回專案。

要用自己的 AI 智能體供應商擷取，請在擷取設定把 **擷取方法** 設為 **助理擷取**，並選擇 Claude Code、Codex 或 Cursor 智能體。它與轉換助理分開選擇。表單下方的說明會寫出接收轉換後文字、欄位與擷取技能的供應商；原始檔案不會傳送。每次助理執行最多處理 12 段，每個值仍須是所屬段落的逐字引文，與 Gateway 完全相同。執行失敗或結果無法使用時會自動重試一次；再次執行此階段時，只會重做尚未完成的分段組。按「停止」會取消正在執行的助理。助理使用你自己的登入與訂閱，不計入 Gateway 額度。

知識庫應用程式頁面最上方是一行標題列：左邊是 **知識庫來源類型**、**知識庫** 與 **知識庫領域**，右邊是連線狀態、**⚙** 與 **收合**。按 **收合** 會把三個選項折成一行名稱；按 **展開** 會再顯示，頁面會記住你的選擇。下方依序是檢視分頁、排成一列的階段標籤（編號、名稱與狀態）與 **自動執行**，以及只在有進度可報告時才出現的一行細進度列。這個區塊會隨頁面捲動，不會蓋住下方內容。要建立或連接知識庫，請先在這裡選擇類型；該類型的來源欄位位於第 1 階段 **輸入與轉檔** 的最上方。

知識庫伺服器連線是整個頁面的設定：請按標題列最右邊的 **⚙**。⚙ 旁會顯示 **已連線** 與伺服器位址，或 **未連線**。在 ⚙ 面板輸入服務管理者提供的伺服器位址，按 **以我的市集帳號連線**。OEP 尚無已儲存的連線時（例如登入未完成），欄位會顯示你上次使用的位址。尚未連線時，選擇 **OEP 知識庫服務** 的第 1 階段只會顯示一行提示與開啟 ⚙ 的按鈕。尚未登入市集時，OEP 會先開啟市集登入，完成後自動繼續，不需輸入權杖或連線碼。請照管理者提供的位址輸入：OEP 只為該位址登入，伺服器不接受其他名稱。OEP 約每兩小時自動更新存取權，長時間作業不會中斷。第一次連線時 OEP 會信任伺服器憑證並顯示 SHA-256 指紋，請與管理者提供的指紋比對。日後憑證若更換（例如管理者執行了 `kb-server cert renew`），OEP 會停下並顯示新指紋與先前信任的指紋。經管理者確認新指紋後再按 **信任新憑證**；在建立知識庫頁面，OEP 會再以自己的對話框確認一次，對話框列出伺服器與兩個指紋，預設選在 **取消**。能力 → 知識庫的 **匯入快照或訂閱** 也會顯示相同的指紋與按鈕。OEP 會顯示服務識別碼，並將短效存取權杖儲存於 Windows 認證管理員。按 **初始化儲存庫** 可建立 BI 知識庫，按 **複製儲存庫** 可選取既有的 BI 知識庫與分支。連線失敗時，⚙ 面板會說明原因，並列出 OEP 嘗試的位址、連接埠與失敗的步驟：該位址沒有服務在聽（伺服器只在安裝時選定的網路位址提供服務）、逾時（網路、防火牆或位址錯誤）、憑證問題或憑證已更換、找不到名稱、登入被拒或已過期，或是市集登入這一步（市集連不上，或 OEP 尚未登入市集）。其他錯誤會附上伺服器自己的回覆。

可從儲存庫和分支清單選擇既有分支，並在服務上建立新分支。知識庫放在 OEP 知識庫服務時，按 **發布** 也會一併更新服務：OEP 會將已審核版本儲存至來源、以 `Publish v<版本號> of <知識庫名稱>` 為訊息提交，並推送到知識庫目前的分支。發布階段接著會顯示，例如 **已發布 v1，已推送至知識庫伺服器（分支 main，提交 abc1234）。** 推送沒有成功時，版本仍然是已發布；OEP 不會覆蓋伺服器上的內容，也不會丟掉你的變更：

- 如果別人先推送到這個分支，請在 **建置來源** 按 **拉取**（兩邊都有新提交時，改按 **合併遠端分支** 再 **提交**），然後按 **推送**。
- 如果尚未連線、登入已過期或網路中斷，請重新登入或連線後按 **重試推送**。它會從失敗的那一步繼續；已提交的版本不會再提交一次。
- 如果工作副本還有其他尚未提交的變更、正在合併中，或不在任何分支上，OEP 會在提交前停下並說明原因。請在 **建置來源** 處理後，用那裡的按鈕完成。

一般 Git 知識庫在發布後，發布階段會提醒這個版本還沒有推送。請將已審核版本儲存至來源，輸入提交訊息，再按 **提交** 和 **推送**；OEP 知識庫服務也保留這些按鈕。按 **拉取** 可取得目前分支上的變更。本機資料夾與同步資料夾維持原本的做法。

要建立知識庫，請填好第 1 階段的欄位後按 **建立此知識庫**（選單中的 **建立知識庫** 只會開啟這個頁面）。建立後，**知識庫** 會選在新的知識庫。切換來源類型再切回來時，頁面會回到你最後為該類型選擇的知識庫；該類型還沒有選過時，會顯示範本，而不是不相關的知識庫。知識庫放在 OEP 知識庫服務時，**建置來源** 在本機的 **建立並切換** 旁提供 **在服務上建立分支**：選擇要從哪個服務分支開始、輸入新分支名稱，再按 **建立分支**。這台電腦上的工作副本不會切換。在 **複製儲存庫** 表單中，**服務上的知識庫** 預設為目前選擇的知識庫，而不是清單中的第一個。

第 3 階段 **基準測試** 一律使用預設模型，或在其設定中選擇的模型；**使用模型協助轉檔** 只影響以模型協助的轉檔（轉換代理與影像辨識）。擷取、基準測試與 **請 AI 幫我修** 會把轉換後的文字或相關段落傳送至已設定的 Gateway 模型，表單下方的說明也會寫出這點。沒有基準題目時，此階段顯示 **已略過**，不核對任何答案，也不會擋住 **送審**。第 2 階段的 **請 AI 幫我修** 會提供這張卡片目前的段落，以及原文中提到卡片名稱、欄位值或規則的段落，所以長篇原文後面的正確句子也找得到。第 2 階段的摘要以卡片計數，與審核看到的一致；需處理的卡片修好後才會送審。按 **送審** 後，**開啟審核** 與發布階段會立即顯示新的審核。

在對應來源區的 {{path:2}}，依結構版本及必要欄位安裝 Schema 並建立草稿範本。若已有候選 JSON，可使用該區提供的 JSON 送審。要變更 BI 卡片，可新增或選擇卡片、指定適用的動作，並填寫標題和欄位。選取來源文字後可採用為引文。

按 **{{path:3}}**，查看狀態再開啟送審草稿。需要模型產生提案時，提供說明並使用提案功能。在附加資料的提案分頁檢查內容後再使用。

Git 知識庫使用 SSH 遠端時，OEP 只會使用已載入 `ssh-agent` 的金鑰。Windows 預設停用 OpenSSH Authentication Agent 服務。以系統管理員身分開啟 PowerShell，依序執行 `Set-Service ssh-agent -StartupType Automatic` 和 `Start-Service ssh-agent`。再於一般 PowerShell 工作階段中執行 `ssh-add` 並指定私密金鑰路徑。確認遠端伺服器的指紋後，先將主機金鑰存入使用者的 `.ssh/known_hosts` 檔案，再從 OEP 連線。Git 操作進行時可按 **停止** 取消。[Microsoft OpenSSH 設定](https://learn.microsoft.com/zh-tw/windows-server/administration/openssh/openssh_keymanagement)

知識庫資料夾由多台電腦共用時，其他電腦建立的寫入鎖須經過 24 小時才會自動回收。若要提前清除遺留的寫入鎖，先確認所有電腦都未在儲存該知識庫，並等候 OneDrive 完成同步。刪除知識庫資料夾內的 `.oep-write` 目錄，等候刪除作業同步完成，再重新儲存。
