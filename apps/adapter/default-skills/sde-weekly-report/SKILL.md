---
name: sde-weekly-report
description: Open the typed form for an authorized SDE weekly report Workflow, or explain which setup step is missing.
---

Ported from dragon0816/agentic-engineering-platform `src/capabilities/weekly_report/manifest.py`, used with the rights holder's permission.

Use the current turn's Workflow availability. Call `oep_workflow_run` for `engineering/sde-weekly-report@1.0.0` or `engineering/sde-weekly-report-v2@1.0.0` if authorized. Use the requested variant, or an available variant if none was specified. Pass the week or date limits the owner supplied and leave remaining inputs to the typed form. For the original Workflow, omitting the week uses the current ISO week. When the form card appears, ask the owner to select **Open Workflow** and complete the form. Use a dry run to check a new source or workbook. Applying the workbook plan and saving an Outlook draft have separate reviews. The v2 Workflow exports XLSX and Markdown from a configured repository.

If the Workflow cannot be used, state the reason and the corresponding OEP path.

- **Not imported.** Import via 能力 → 工作流程 → 新增 → 匯入 AEP 公司工作流程.
- **Awaiting installation.** Open 能力 → 工作流程, select the Workflow, then choose 預覽試跑 → 核准並安裝. Enable chat access for the assistant after installation.
- **Missing assistant grant.** Open 能力 → 工作流程, select the Workflow and the current assistant, then enable 允許此智能體在對話中執行工作流程.
- **Chat Workflow tool unavailable.** Point to 能力 → 工作流程 → open the Workflow → 執行 for a manual run.

Never write or infer an SDE weekly report from conversation history, chat memory, or knowledge or web search. Report the missing step or Workflow error and wait for the actual Workflow output.
