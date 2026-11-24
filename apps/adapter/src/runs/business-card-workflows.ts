// Operations and Skill routing adapted from AEP src/capabilities/business_cards/manifest.py
// and src/host_runtime/business_cards_tools.py.
// Source: dragon0816/agentic-engineering-platform@861d0c0ca0813073f3944d4aff88818980beff2a
import { cardFields } from './business-card-store.ts';

export const cardTargets = {
  addCard: 'business-cards/add-card@1.0.0',
  addSignature: 'business-cards/add-from-signature@1.0.0',
  edit: 'business-cards/edit-person@1.0.0',
  find: 'business-cards/find@1.0.0',
  list: 'business-cards/list@1.0.0',
  history: 'business-cards/history@1.0.0',
  proposals: 'business-cards/proposals@1.0.0',
  line: 'business-cards/set-reporting-line@1.0.0',
  removeLine: 'business-cards/remove-reporting-line@1.0.0',
  status: 'business-cards/set-status@1.0.0',
  store: 'business-cards/store-candidates@1.0.0',
  undo: 'business-cards/undo@1.0.0',
  harvest: 'business-cards/harvest-signatures@1.0.0',
  chart: 'business-cards/org-chart@1.0.0',
} as const;

export const cardWrites = new Set<string>([
  cardTargets.addCard, cardTargets.addSignature, cardTargets.edit, cardTargets.line,
  cardTargets.removeLine, cardTargets.status, cardTargets.store, cardTargets.undo,
]);
export const cardOperations = new Set<string>(Object.values(cardTargets));
const field = (name: string, label: string, rest: Record<string, unknown> = {}) => ({ name, label, kind: 'text', ...rest });
const person = field('person', '聯絡人 / Contact', { kind: 'select', choices_source: 'fn:business-cards.people', required: true });
const company = field('company', '公司 / Company');
const photo = field('photo', '名片照片 / Card photo', { kind: 'upload', accept: ['.png', '.jpg', '.jpeg'], required: true });
const mail = field('messages', '郵件檔案 / Mail files', { kind: 'upload', accept: ['.eml', '.msg'], multiple: true });
const folder = field('folder', '郵件資料夾 / Mail folder', { kind: 'folder', channels: ['web'] });
const ack = [{ name: 'reviewed', label: '繼續 / Continue', kind: 'boolean', required: true,
  true_label: '繼續 / Continue', false_label: '結束 / End' }];
const ref = (step_index: number, ...path: string[]) => ({ source: 'step', step_index, path });
const fixed = (value: unknown) => ({ source: 'fixed', value });
const run = { source: 'run' };
const read = (capability: string) => ({ capability, inputs: { request: run } });
const review = (step: number) => ({
  capability: 'oep/request-input@1.0.0',
  inputs: {
    prompt: fixed('請在審核頁處理名片提案，再回來繼續。 / Decide the card proposal in Review, then continue.'),
    fields: fixed(ack), proposal: ref(step, 'id'),
  },
});
const workflow = (identity: string, description: string, parameters: unknown[],
  steps: { capability: string; inputs: Record<string, unknown> }[] = [read(identity)]) =>
  ({ metadata: { identity }, kind: 'workflow', description, parameters, steps });

function mutation(identity: string, description: string, parameters: unknown[]) {
  return { ...workflow(identity, description, parameters, [read(identity), review(0)]),
    outputs: { proposal: ref(0, 'id') } };
}

export const cardWorkflows = [
  mutation(cardTargets.addCard, 'Read a card photo and submit contact details for review.', [photo,
    field('allow_vision', '允許 Gateway 影像辨識 / Allow Gateway vision', { kind: 'boolean', default: false })]),
  mutation(cardTargets.addSignature, 'Read a pasted email signature and submit a contact for review.',
    [field('signature', '郵件簽名 / Signature', { required: true })]),
  mutation(cardTargets.edit, 'Submit contact field corrections for review.',
    [person, ...cardFields.map(name => field(name, name)), field('clear', '清除的欄位 / Fields to clear', {
      kind: 'select', multiple: true, options: cardFields,
    })]),
  workflow(cardTargets.find, 'Find approved contacts by name, company, email or another field.',
    [field('query', '搜尋 / Search', { required: true })]),
  workflow(cardTargets.list, 'List approved contacts.', [company]),
  workflow(cardTargets.history, 'Show approved contact changes and their undo IDs.', [{ ...person, required: false }]),
  workflow(cardTargets.proposals, 'List card proposals in the owner review queue.', []),
  mutation(cardTargets.line, 'Submit a reporting line for review.', [person, { ...person, name: 'manager', label: '主管 / Manager' },
    field('evidence_kind', '根據 / Evidence', { kind: 'select', default: 'user', choices: [
      { value: 'user', label: '擁有者 / Owner' }, { value: 'signature', label: '簽名檔 / Signature' },
      { value: 'email_content', label: '郵件內容 / Email' }, { value: 'title_inference', label: '職稱推論 / Title inference' },
    ] }), field('evidence_ref', '根據說明 / Evidence note')]),
  mutation(cardTargets.removeLine, 'Submit removal of a reporting line for review.', [person]),
  mutation(cardTargets.status, 'Submit a change to a contact’s employment status for review.', [person,
    field('status', '在職狀態 / Employment status', { kind: 'select', required: true, choices: [
      { value: 'active', label: '在職 / Active' }, { value: 'left', label: '已離職 / Left' },
    ] }), field('effective_date', '生效日期 / Effective date', { kind: 'date' }), field('reason', '原因 / Reason')]),
  mutation(cardTargets.undo, 'Submit reversal of the latest approved change for review.', [
    { ...person, required: false }, field('change', '異動 ID / Change ID'),
  ]),
  workflow(cardTargets.harvest, 'Extract candidates from selected email messages without saving contacts.',
    [mail, folder, field('domain', '郵件網域 / Sender domain')]),
  mutation(cardTargets.store, 'Submit selected signature candidates for review.', [
    field('harvest', '擷取紀錄 ID / Harvest run ID', { required: true }),
    field('selection', '候選人編號 / Candidate numbers', { kind: 'text_list', required: true, help: 'all 或逐行輸入編號 / all or one number per line' }),
  ]),
  workflow(cardTargets.chart, 'Export an organization chart from approved contacts.', [company,
    field('format', '格式 / Format', { kind: 'select', options: ['html', 'png', 'both'], default: 'both' })]),
];
