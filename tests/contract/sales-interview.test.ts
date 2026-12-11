import assert from 'node:assert/strict';
import { test } from 'node:test';
import { subagentExcludedTools } from '../../apps/adapter/src/agent-plugins/subagent-template.ts';
import { salesInterviewCard, salesInterviewTool, salesInterviewToolDefinition } from '../../apps/adapter/src/opencode/sales-interview-tools.ts';
import { allowedModelTool, brokerToolNames, sessionPermissions } from '../../apps/adapter/src/opencode/permissions.ts';
import { agentTemplateSettings } from '../../apps/adapter/src/runs/agent-templates.ts';
import { salesFieldAliases, salesFieldLabels, salesInterviewFields, salesNotesVault, salesSource } from '../../apps/adapter/src/runs/sales-notes-workflow.ts';

test('the save tool accepts only the interview fields as text and rejects everything else', () => {
  const { validate } = salesInterviewToolDefinition;
  assert.equal(validate({ fields: { Application: '產線檢測', Decision: '待確認' } }), true);
  assert.equal(validate({ fields: { Application: '產線檢測' }, notes: '逐字稿\n第二行' }), true);
  assert.equal(validate({ fields: {} }), false, 'an empty record');
  assert.equal(validate({ fields: { Application: '   ' } }), false, 'only blank values');
  assert.equal(validate({ fields: { Owner: 'x' } }), false, 'an unknown key');
  assert.equal(validate({ fields: { Budget: 500 } }), false, 'a number');
  assert.equal(validate({ fields: { Budget: 'a\u0000b' } }), false, 'a control character');
  assert.equal(validate({ fields: { Budget: 'x'.repeat(1001) } }), false, 'too long');
  assert.equal(validate({ fields: { Budget: '1' }, extra: true }), false, 'an extra argument');
  assert.deepEqual(salesInterviewFields, ['Application', 'Budget', 'End customer', 'Decision', 'Time', 'Competitor', 'Customer/company', 'Contact', 'Date']);
  assert.equal(salesFieldLabels['End customer'], '終端客戶');
  assert.equal(salesFieldAliases.get('終端客戶'), 'End customer');
});

test('a saved interview is a new Sales 筆記 card with literal values, today as default date and its own source', () => {
  const now = new Date('2026-12-11T03:00:00Z');
  const args = { fields: { Application: ' 鏡頭對位 ', Budget: '約 50 萬 TWD（暫定）', 'End customer': '車用模組廠', Decision: '待確認', Time: 'Q3' },
    notes: '今天拜訪' };
  const first = salesInterviewCard(args, { conversation: 'c1', caller: 'agent-x', channel: false, now });
  const second = salesInterviewCard(args, { conversation: 'c1', caller: 'agent-x', channel: true, now });
  assert.notEqual(first.id, second.id, 'every save makes a new card');
  assert.equal(first.vault, salesNotesVault);
  assert.equal(first.title, '鏡頭對位');
  assert.deepEqual(first.fields, { Application: '鏡頭對位', Budget: '約 50 萬 TWD（暫定）', 'End customer': '車用模組廠', Decision: '待確認',
    Time: 'Q3', Competitor: null, 'Customer/company': null, Contact: null, Date: '2026-12-11' });
  assert.deepEqual(first.provenance.Budget, { source: salesSource(first.id), basis: 'sales-interview', evidence: '約 50 萬 TWD（暫定）' });
  assert.equal(first.raw?.photos.length, 0);
  assert.match(first.raw!.text, /^Application: 鏡頭對位\nBudget: 約 50 萬 TWD（暫定）[\s\S]*\n\n今天拜訪$/);
  assert.equal(first.raw?.metadata.origin, 'chat-interview');
  assert.equal(second.raw?.metadata.origin, 'telegram-interview');
  const titled = salesInterviewCard({ fields: { 'Customer/company': '合成光電', Date: '2026-12-01' } }, { conversation: 'c', caller: 'a', channel: false });
  assert.equal(titled.title, '合成光電');
  assert.equal(titled.fields.Date, '2026-12-01');
  assert.throws(() => salesInterviewCard({ fields: { Owner: 'x' } }, { conversation: 'c', caller: 'a', channel: false }), /sales-interview-invalid/);
});

test('only the owner\'s desktop and Telegram turns of an assistant with the Skill get the save tool', () => {
  assert.ok(brokerToolNames.includes(salesInterviewTool));
  assert.ok(subagentExcludedTools.has(salesInterviewTool));
  const allowed = (scope: Parameters<typeof sessionPermissions>[0]) => allowedModelTool(sessionPermissions(scope), salesInterviewTool);
  assert.equal(allowed({ origin: 'web', agentID: 'agent-x', salesInterview: true }), true);
  assert.equal(allowed({ origin: 'channel', agentID: 'agent-x', salesInterview: true }), true);
  assert.equal(allowed({ origin: 'web', agentID: 'agent-x' }), false);
  assert.equal(allowed({ origin: 'web', agentID: 'agent-x', salesInterview: true, subagent: true }), false);
  assert.equal(allowed({ origin: 'delegation', agentID: 'agent-x', salesInterview: true }), false);
});

test('the 業務訪談 template is a Gateway assistant with only the interview Skill', () => {
  const zh = agentTemplateSettings('sales-interview', 'zh-TW');
  const en = agentTemplateSettings('sales-interview', 'en');
  assert.deepEqual([zh.name, en.name], ['業務訪談', 'Sales interview']);
  for (const settings of [zh, en]) {
    assert.equal(settings.modelSource, 'gateway');
    assert.deepEqual(settings.skills, ['sales-interview']);
    assert.deepEqual([settings.webRead, settings.webSearch, settings.delegationEnabled, settings.orchestrationEnabled], [false, false, false, false]);
    assert.ok(settings.instructions.length <= 4000 && settings.introduction.length <= 500);
  }
});
