// Ported from dragon0816/agentic-engineering-platform's installed weekly report, release package
// and chipset report manifests, used with the rights holder's permission.
export const companyTargets = {
  prepare: 'company-workflows/prepare@1.0.0', apply: 'company-workflows/apply@1.0.0',
  mail: 'company-workflows/save-draft@1.0.0', export: 'company-workflows/export-weekly@1.0.0',
  // Only fixed company definitions may drive the browser or write the sales report.
  browse: 'oep/browser-operate@1.0.0', salesReport: 'company-workflows/sales-orders-report@1.0.0',
} as const;
export const companyIds = {
  weekly: 'engineering/sde-weekly-report@1.0.0',
  weeklyV2: 'engineering/sde-weekly-report-v2@1.0.0',
  releasePreview: 'engineering/release-package-preview@1.0.0',
  releasePrepare: 'engineering/release-package-prepare@1.0.0',
  releaseApply: 'engineering/release-package-apply-isolated@1.0.0',
  releaseCommit: 'engineering/release-package-commit@1.0.0',
  releasePush: 'engineering/release-package-push@1.0.0',
  chipset: 'engineering/sales-to-chipset@1.0.0',
  chipsetPreview: 'engineering/sales-to-chipset-preview@1.0.0',
  salesOrders: 'engineering/sap-sales-orders-report@1.0.0',
} as const;
// These are the exact local draft manifests from the previous company import.
export const previousCompanyDigests = new Map([
  [companyIds.weekly, '772b282abe24d85b004c0cce6d3ff8fcaa8ebbded26b72fec1fb6cdd106e5f58'],
  [companyIds.chipset, '2f6703b7879ef0d2ddcb70e2ad7f2917516bf961f51f2c894526a9a89a22c206'],
]);

export type CompanyWorkflow = keyof typeof companyIds;
const companyKinds = Object.keys(companyIds) as CompanyWorkflow[];
export const releaseHasChoices = (kind?: CompanyWorkflow) => kind === 'releasePreview' || kind === 'releasePrepare' || kind === 'releaseApply';
const fixed = (value: unknown) => ({ source: 'fixed', value });
const from = (step_index: number, ...path: string[]) => ({ source: 'step', step_index, path });
const setting = (name: string, label: string) => ({ name, label, kind: 'text', scope: 'static', required: true, min_length: 1 });
const text = (name: string, label: string, required = false) => ({ name, label, kind: 'text', required, min_length: 1 });
const releaseChoice = (name: string, label: string, required = false) =>
  ({ ...text(name, label, required), kind: 'select', allow_other: true, choices_source: 'fn:release-package.versions' });
const dryRun = { name: 'dry_run', label: '執行方式 / Execution mode', kind: 'boolean', default: true,
  true_label: '只試跑 / Preview only', false_label: '審核後執行 / Apply after review' };
const plan = { capability: companyTargets.prepare, inputs: { request: { source: 'run' } } };
const canApply = from(0, 'canApply');
const canDraft = from(0, 'canDraft');

function approval(prompt: string, when = canApply, summary = from(0, 'review')) {
  return { capability: 'oep/request-input@1.0.0', when, inputs: {
    prompt: fixed(prompt), summary,
    fields: fixed([{ name: 'apply', label: '核准此計畫 / Approve this plan', kind: 'boolean', required: true,
      true_label: '核准 / Approve', false_label: '拒絕 / Decline' }]),
  } };
}

const effect = (capability: string, checkpoint: number, when = canApply) =>
  ({ capability, when, inputs: { plan: from(0), consent: from(checkpoint, 'apply') } });

function workflow(kind: CompanyWorkflow, description: string, parameters: readonly unknown[],
  steps: readonly unknown[] = []) {
  return { metadata: { identity: companyIds[kind] }, kind: 'workflow', description, parameters, steps: [plan, ...steps] };
}

const releaseProfile = setting('profile', '發行連接設定 / Release connector profile');
const checkout = text('checkout_path', '簽出目錄 / Checkout directory', true);
const inbox = text('inbox_path', '來源目錄 / Inbox directory', true);
const allowedRoot = text('allowed_root', '隔離根目錄 / Isolation root', true);
const repo = text('release_repo_url', '發行儲存庫 / Release repository URL', true);
const workRoot = text('work_root', '工作根目錄 / Work root', true);
const releaseInfo = [
  text('companyName', '客戶名稱 / Company name', true), text('chipsetId', '晶片組 / Chipset', true),
  releaseChoice('cmpKtOption', 'CMP 選項 / CMP option', true),
];
const chipsetVersion = releaseChoice('chipsetVersion', '晶片組版本 / Chipset version');
const testcaseVersion = releaseChoice('generalTestcaseVersion', '通用測項版本 / General testcase version');
const verifyRelease = [releaseProfile, repo, workRoot, inbox, allowedRoot, text('branch', '分支 / Branch', true)];
const salesProfile = setting('profile', '銷售連接設定 / Sales connector profile');
const maxRows = { name: 'max_rows', label: '資料列上限 / Maximum source rows', kind: 'integer', default: 100, minimum: 1, maximum: 500 };
const apply = [effect(companyTargets.apply, 1)];
const weeklyProfile = setting('profile', '週報連接設定 / Weekly connector profile');

export const companyWorkflows = {
  weekly: workflow('weekly', 'SDE 週報 / SDE weekly report. Review GitHub Project activity and update the weekly scratch sheet.',
    [weeklyProfile, text('week', '報告週次（YYYY_WW） / Report week (YYYY_WW)'),
      { name: 'since', label: '開始日期 / From date', kind: 'date' },
      { name: 'until', label: '結束日期 / Through date', kind: 'date' },
      { name: 'max_issues', label: '議題上限 / Maximum issues', kind: 'integer', default: 40, minimum: 1, maximum: 100 },
      dryRun, { name: 'draft_mail', label: '審核 Outlook 草稿 / Review Outlook draft', kind: 'boolean', default: false }], [
      approval('審核週報工作表變更 / Review weekly workbook changes'),
      approval('審核並允許儲存 Outlook 草稿 / Review and allow saving the Outlook draft', canDraft, from(0, 'mailReview')),
      effect(companyTargets.apply, 1),
      { ...effect(companyTargets.mail, 2, canDraft), inputs: {
        plan: from(0), consent: from(2, 'apply'), workbook: from(3),
      } },
    ]),
  weeklyV2: workflow('weeklyV2', 'SDE 週報 v2 / SDE weekly report v2. Export GitHub repository issue activity as XLSX and Markdown.',
    [weeklyProfile, text('week', '報告週次（YYYY_WW） / Report week (YYYY_WW)', true),
      text('github_repo', 'GitHub 儲存庫 / GitHub repository', true), dryRun],
    [approval('審核週報匯出 / Review weekly report exports'), effect(companyTargets.export, 1)]),
  releasePreview: workflow('releasePreview', '發行套件預覽 / Release package preview. Inspect the plan for an existing checkout.',
    [releaseProfile, checkout, inbox, ...releaseInfo, chipsetVersion, testcaseVersion]),
  releasePrepare: workflow('releasePrepare', '準備發行套件 / Prepare release package. Resolve versions and populate a new isolated checkout.',
    [releaseProfile, repo, workRoot, inbox, allowedRoot, ...releaseInfo, testcaseVersion, dryRun],
    [approval('審核新隔離簽出與套件檔案 / Review the new isolated checkout and package files'), ...apply]),
  releaseApply: workflow('releaseApply', '套用隔離發行套件 / Apply release package in an isolated checkout.',
    [releaseProfile, checkout, inbox, allowedRoot, ...releaseInfo, chipsetVersion, testcaseVersion, dryRun],
    [approval('審核隔離簽出的檔案與版本 / Review files and versions for the isolated checkout'), ...apply]),
  releaseCommit: workflow('releaseCommit', '提交發行套件 / Commit release package. Verify the branch and package fingerprint before committing.',
    [...verifyRelease, text('fingerprint', '套件指紋 / Package fingerprint', true), dryRun],
    [approval('審核並提交已驗證的套件 / Review and commit the verified package'), ...apply]),
  releasePush: workflow('releasePush', '推送發行套件 / Push release package. Publish the verified commit with a normal push.',
    [...verifyRelease, text('commit', '提交雜湊 / Commit hash', true), dryRun],
    [approval('審核並推送已驗證的提交 / Review and push the verified commit'), ...apply]),
  chipset: workflow('chipset', '銷售轉晶片組 / Sales to chipset. Review sales opportunities and source changes before updating the staging sheet.',
    [salesProfile, maxRows, dryRun], [approval('審核要寫入的晶片組需求 / Review the chipset requirements to write'), ...apply]),
  chipsetPreview: workflow('chipsetPreview', '銷售轉晶片組預覽 / Sales to chipset preview. Inspect source differences and staging rows.',
    [salesProfile, maxRows]),
  // Port of AEP engineering/sap-sales-orders-report@1.0.9. The browser script, fiscal year, rates, mapping workbook
  // and output folder are fixed in the local profile. Preview reads and summarizes without writing a workbook.
  salesOrders: { metadata: { identity: companyIds.salesOrders }, kind: 'workflow',
    description: '銷售訂單月報 / Sales orders report. Read the CRM sales orders in Edge, then write a new Owner × month workbook in EUR.',
    parameters: [setting('profile', '銷售訂單報表設定 / Sales orders report profile')],
    steps: [{ capability: companyTargets.browse, inputs: { request: { source: 'run' } } },
      { capability: companyTargets.salesReport, inputs: { read: from(0) } }] },
} as const;

export function companyWorkflowKind(id: string, definition: unknown) {
  return companyKinds.find(kind => companyIds[kind] === id && JSON.stringify(companyWorkflows[kind]) === JSON.stringify(definition));
}
