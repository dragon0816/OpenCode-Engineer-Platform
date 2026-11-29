// Sample Workflows for OCR and field extraction (capability builder B1-B). They are imported as drafts from
// Capabilities → Workflows → Add → OCR samples, then follow the normal review: owner preview, approval, and a per-assistant
// grant. Nothing is approved or enabled by default. Both end with a CSV file so the result can go into Excel or Outlook.
import { targets } from './workflow-definition.ts';

const fixed = (value: unknown) => ({ source: 'fixed', value });
const step = (step_index: number, ...path: string[]) => ({ source: 'step', step_index, path });
const run = (name: string) => ({ source: 'run', path: [name] });

function sample(identity: string, title: string, description: string, upload: { name: string; label: string },
  fields: Record<string, unknown>[], file: string) {
  return {
    kind: 'workflow',
    metadata: { identity, title },
    description,
    parameters: [{ name: upload.name, label: upload.label, kind: 'upload', accept: ['.png', '.jpg', '.jpeg', '.pdf'], required: true }],
    steps: [
      { capability: targets.ocr, inputs: { file: run(upload.name), engine: fixed('auto') } },
      { capability: targets.fields, inputs: { ocr: step(0), fields: fixed(fields), threshold: fixed(0.8) } },
      { capability: targets.write, inputs: { name: fixed(file), content: step(1, 'csv') } },
    ],
    outputs: { values: step(1, 'values'), file: step(2) },
    checks: [{ check_id: 'csv', step_index: 2, kind: 'files_nonempty', pattern: '*.csv' }],
  };
}

export const questionnaireWorkflow = sample('oep/questionnaire-extract@1.0.0', '問卷擷取 / Questionnaire extraction',
  'Read a scanned questionnaire with OCR, extract its answers with positions and confidence, ask a person to confirm the ' +
  'uncertain answers, and save them as questionnaire.csv. 以 OCR 讀取問卷，擷取答案，信心不足的欄位請人確認後存成 CSV。',
  { name: 'form', label: '問卷圖片或 PDF / Questionnaire image or PDF' }, [
    { name: 'respondent', label: '填寫人 / Respondent', type: 'text', example: 'Alice Example', labels: ['Respondent', '填寫人', 'Name', '姓名'], required: true },
    { name: 'department', label: '部門 / Department', type: 'text', example: 'Quality', labels: ['Department', '部門', 'Team'] },
    { name: 'date', label: '日期 / Date', type: 'date', example: '2026-11-30', labels: ['Date', '日期'] },
    { name: 'satisfaction', label: '滿意度 (1-5) / Satisfaction (1-5)', type: 'integer', example: '4', labels: ['Satisfaction', '滿意度', 'Rating'] },
    { name: 'email', label: '電子郵件 / Email', type: 'email', example: 'alice@example.test', labels: ['Email', 'E-mail', '電子郵件'] },
    { name: 'comments', label: '意見 / Comments', type: 'text', example: 'Faster delivery', labels: ['Comments', 'Comment', '意見'] },
  ], 'questionnaire.csv');

export const businessCardImportWorkflow = sample('oep/business-card-import@1.0.0', '名片匯入 / Business card import',
  'Read a business card photo with OCR, extract the contact fields with positions and confidence, ask a person to confirm ' +
  'the uncertain fields, and save the contact as contact.csv. 以 OCR 讀取名片，信心不足的欄位請人確認後存成 CSV。',
  { name: 'card', label: '名片照片 / Card photo' }, [
    { name: 'name', label: '姓名 / Name', type: 'text', example: 'Alice Example', labels: ['Name', '姓名'], required: true },
    { name: 'company', label: '公司 / Company', type: 'text', example: 'Example Labs', labels: ['Company', '公司'] },
    { name: 'title', label: '職稱 / Title', type: 'text', example: 'Test Engineer', labels: ['Title', '職稱'] },
    { name: 'email', label: '電子郵件 / Email', type: 'email', example: 'alice@example.test', labels: ['Email', 'E-mail', '電子郵件'] },
    { name: 'phone', label: '電話 / Phone', type: 'phone', example: '+886 2 0000 0000', labels: ['Tel', 'Phone', '電話'] },
    { name: 'mobile', label: '手機 / Mobile', type: 'phone', example: '+886 900 000 000', labels: ['Mobile', '手機'] },
    { name: 'address', label: '地址 / Address', type: 'text', example: '1 Example Road', labels: ['Address', '地址'] },
  ], 'contact.csv');

export const sampleWorkflows = [questionnaireWorkflow, businessCardImportWorkflow];
