// OEP's own note on a Teams question that an external helper answers (owner decision 2026-12-12): the helper has no Teams
// tools, so OEP says that Teams needs a Gateway model and where to switch, or keeps the existing "Read Teams is off" text.
// The decision uses the same trigger that offers the Teams tools on Gateway turns.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { publicRun } from '../../apps/adapter/src/http/chat.ts';
import { teamsHelperHint, teamsHintLine } from '../../apps/adapter/src/opencode/teams-hint.ts';
import { teamsMessages } from '../../apps/adapter/src/runs/teams-web.ts';
import type { RunRecord } from '../../packages/contracts/src/run.ts';
import en from '../../apps/web/src/i18n/en.js';

const zh = (await import(new URL('../../apps/web/src/i18n/zh-TW.js', import.meta.url).href) as { default: Record<string, string> }).default;

const on = { read: true };
const off = { read: false };
const teamsQuestions = ['Teams 最近有誰找我', '今天teams有那些新的訊息', 'Alice 昨天在 Teams 跟我說了什麼', 'find Teams discussions about Project X'];
const ordinary = ['我們有三個teams', 'how many teams work on 5G', '幫我整理這份報告', 'Summarise the attached log'];

test('a helper turn with a Teams question gets the Gateway note', () => {
  for (const source of ['claude_code', 'codex_cli', 'cursor_agent', 'gemini_cli', 'antigravity_cli', 'copilot_cli']) {
    for (const text of teamsQuestions) {
      assert.equal(teamsHelperHint({ text, source, ownerTurn: true, teams: on }), 'gateway', `${source}: ${text}`);
    }
  }
});

test('a Gateway turn never gets the note: it has the Teams tools', () => {
  for (const text of teamsQuestions) assert.equal(teamsHelperHint({ text, source: 'gateway', ownerTurn: true, teams: on }), undefined);
  for (const text of teamsQuestions) assert.equal(teamsHelperHint({ text, source: 'gateway', ownerTurn: true, teams: off }), undefined);
});

test('a message that is not about Teams gets no note', () => {
  for (const text of ordinary) assert.equal(teamsHelperHint({ text, source: 'claude_code', ownerTurn: true, teams: on }), undefined, text);
});

test('Read Teams off keeps the existing teams-disabled text instead of the Gateway note', () => {
  assert.equal(teamsHelperHint({ text: teamsQuestions[0], source: 'claude_code', ownerTurn: true, teams: off }), 'disabled');
  assert.equal(teamsHintLine('disabled', 'Claude Code', 'zh-TW'), teamsMessages['teams-disabled']['zh-TW']);
  assert.equal(teamsHintLine('disabled', 'Claude Code', 'en'), teamsMessages['teams-disabled'].en);
  // The web shows the same text from its own table.
  assert.equal(zh['server.teams-disabled'], teamsMessages['teams-disabled']['zh-TW']);
  assert.equal(en['server.teams-disabled'], teamsMessages['teams-disabled'].en);
});

test('only the owner\'s own chat turns, and only where Teams is set up, get a note', () => {
  // Delegated runs, schedules, Workflows and sub-agents never get the Teams tools on Gateway either.
  assert.equal(teamsHelperHint({ text: teamsQuestions[0], source: 'claude_code', ownerTurn: false, teams: on }), undefined);
  assert.equal(teamsHelperHint({ text: teamsQuestions[0], source: 'claude_code', ownerTurn: true }), undefined);
});

test('the note texts name the helper and the place to switch, in zh-TW and en', () => {
  assert.equal(zh['chat.helper-teams-gateway'], 'Teams 工具只在使用 Gateway 模型的對話中提供，這個對話目前使用 {helper}。' +
    '要查 Teams，請按訊息框下方的「模型」，在「公司 Gateway」選一個模型後再問一次。');
  assert.equal(en['chat.helper-teams-gateway'], 'Teams tools are offered only in conversations that use a Gateway model; this ' +
    'conversation uses {helper}. To ask about Teams, press Model under the message box, choose a model under Company Gateway, and ask again.');
  // The labels it names are the composer's model button and the picker's Gateway provider.
  assert.equal(zh['ui.model'], '模型');
  assert.equal(zh['providers.gateway'], '公司 Gateway');
  assert.equal(en['ui.model'], 'Model');
  assert.equal(en['providers.gateway'], 'Company Gateway');
  // Telegram uses the assistant's default model, so its line points at that setting.
  const zhLine = teamsHintLine('gateway', 'Claude Code', 'zh-TW');
  assert.match(zhLine, /^Teams 工具只在使用 Gateway 模型的對話中提供，這個智能體目前使用 Claude Code。/);
  assert.match(zhLine, /「模型」分頁 →「預設模型」選一個「公司 Gateway」模型/);
  assert.equal(zh['agents.tab-model'], '模型');
  assert.equal(zh['agents.defaultModel'], '預設模型');
  const enLine = teamsHintLine('gateway', 'Codex', 'en');
  assert.match(enLine, /^Teams tools are offered only in conversations that use a Gateway model; this assistant uses Codex\./);
  assert.match(enLine, /Model tab → Default model\.$/);
  assert.equal(en['agents.tab-model'], 'Model');
  assert.equal(en['agents.defaultModel'], 'Default model');
});

test('the run sent to the page carries the note with the helper\'s name, and nothing without one', () => {
  const run = (teamsHint?: 'gateway' | 'disabled') => ({ id: 'synthetic-run', mode: 'external-chat', state: 'verified', createdAt: 1,
    workspace: 'synthetic', alias: 'synthetic', sessionID: 'synthetic', submissionID: 'synthetic', retries: 0, errors: [],
    external: { provider: 'claude_code', text: 'Teams 最近有誰找我', digest: 'synthetic', includesSources: false, ...(teamsHint && { teamsHint }) },
  }) as unknown as RunRecord;
  assert.deepEqual(publicRun(run('gateway')).externalTeamsHint, { code: 'gateway', helper: 'Claude Code' });
  assert.deepEqual(publicRun(run('disabled')).externalTeamsHint, { code: 'disabled', helper: 'Claude Code' });
  assert.equal('externalTeamsHint' in publicRun(run()), false);
});
