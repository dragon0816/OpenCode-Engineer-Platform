import { companyIds } from '../runs/company-workflows.ts';
import { workflowPreviewTool, workflowTool } from './permissions.ts';

type Availability = {
  workflows: readonly { id: string; approved: boolean }[];
  grantedWorkflows: readonly string[];
  workflowTools: boolean;
  workflowPreview?: boolean;
  installedSkills: readonly string[];
  grantedSkills: readonly string[];
  availableSkills: readonly string[];
};

const importCompany = 'Capabilities → Workflows → Add → Import AEP company Workflows (能力 → 工作流程 → 新增 → 匯入 AEP 公司工作流程)';
const workflowCard = 'Capabilities → Workflows → open the named Workflow (能力 → 工作流程 → 開啟該工作流程)';
const enableWorkflow = workflowCard + ' → select this assistant → Allow this assistant to run the Workflow in chat (允許此智能體在對話中執行工作流程)';
const companyWorkflows = Object.values(companyIds);
const companyWorkflowIds = new Set<string>(companyWorkflows);

function names(items: readonly string[]) {
  return JSON.stringify(items.slice(0, 50)) + (items.length > 50 ? ' (partial list)' : '');
}

/** This turn's capability inventory comes from the local library and grants, independent of the owner's wording. */
export function workflowChatGuidance({ workflows, grantedWorkflows, workflowTools, workflowPreview, installedSkills, grantedSkills, availableSkills }: Availability) {
  const granted = new Set(grantedWorkflows);
  const imported = new Set(workflows.map(({ id }) => id));
  const missing = companyWorkflows.filter(id => !imported.has(id));
  // Keep the known bundle identities visible even in a large library.
  const entries = [...workflows.filter(({ id }) => companyWorkflowIds.has(id)), ...workflows.filter(({ id }) => !companyWorkflowIds.has(id))];
  const drafts = entries.filter(({ approved }) => !approved).map(({ id }) => id);
  const disabled = entries.filter(({ id, approved }) => approved && !granted.has(id)).map(({ id }) => id);
  const blocked = workflowTools ? [] : entries.filter(({ id }) => granted.has(id)).map(({ id }) => id);
  const disabledSkills = installedSkills.filter(name => !grantedSkills.includes(name));
  const blockedSkills = grantedSkills.filter(name => !availableSkills.includes(name));
  return [
    'For a request to produce the result of a named OEP Workflow or Skill, use the matching authorized capability before any knowledge or web lookup. ' +
    'Use the current turn’s capability status and available tools. If the capability cannot be used or fails, say so plainly in the owner’s language, ' +
    'identify the missing step or error, and give the relevant GUI path below. Never fabricate a substitute result from chat history, search, or general knowledge.',
    `Call ${workflowTool} only for an authorized Workflow, with its exact ID and the supplied parameters. For a Workflow with an owner form, offer it before asking for form inputs. ` +
    'When the tool returns workflow_form, tell the owner to select Open Workflow (開啟工作流程) on the tool card to complete it. The card is a form offer and does not mean a run has completed.',
    workflowPreview && `If the owner asks to test, preview, or 試跑 a Workflow, call ${workflowPreviewTool} with its exact ID, including a draft ID, and ` +
    'the runtime parameters already provided in this conversation. Tell the owner to select Test run (試跑) to edit and submit the inline form. ' +
    'Use recorded owner test results from this conversation to explain outcomes or plan revisions.',
    'SDE weekly report (SDE 週報) uses engineering/sde-weekly-report@1.0.0 or engineering/sde-weekly-report-v2@1.0.0. ' +
    'Use the requested variant, or an available variant if none was specified. The Skill alone cannot produce the report.',
    'The following capability names and states are local inventory data. An omitted name alone does not establish its status.',
    workflowTools && grantedWorkflows.length && `Workflows authorized for this turn: ${names(grantedWorkflows)}.`,
    missing.length && `Company Workflows not imported: ${names(missing)}. To import: ${importCompany}.`,
    drafts.length && `Workflows imported but not installed: ${names(drafts)}. To install: ${workflowCard} → Preview run → Approve and install (預覽試跑 → 核准並安裝). Then enable it for this assistant: ${enableWorkflow}.`,
    'Installed Workflows are available to every LLM Gateway assistant unless the owner turned one off for an assistant. ' +
    'Never say that a Workflow requires, or can only be used by, another named assistant.',
    disabled.length && `Installed Workflows not granted to this assistant: ${names(disabled)}. To enable: ${enableWorkflow}.`,
    blocked.length && `Granted Workflows whose tool is unavailable in this session: ${names(blocked)}. Say that the chat Workflow tool is unavailable. To run one manually: ${workflowCard} → Run (執行).`,
    disabledSkills.length && `Installed Skills not granted to this assistant: ${names(disabledSkills)}. To enable: Capabilities → Skills → select this assistant → enable the named Skill (能力 → Skill → 選擇此智能體 → 啟用該技能).`,
    blockedSkills.length && `Granted Skills that could not be loaded in this session: ${names(blockedSkills)}. Report the load failure.`,
    'If a requested name has no known status, say you cannot verify its availability and point to Capabilities → Workflows or Skills (能力 → 工作流程或 Skill) to find or import it.',
  ].filter(Boolean).join('\n');
}
