import assert from 'node:assert/strict';
import { test } from 'node:test';
import { asksForDelegation, assistantLink, externalDelegationNote, helperBlock, namedAssistantNote, namedAssistants, noProjectFolderNote, orchestrationOffNote } from '../../apps/adapter/src/opencode/delegation-guidance.ts';
import { delegateTool, listSpecialistsTool } from '../../apps/adapter/src/opencode/permissions.ts';
import { withheldTools } from '../../apps/adapter/src/opencode/tool-groups.ts';

// The request a colleague sent to a project assistant on 2026-12-07, which answered that it had no sub-agent tool.
const colleague = '你可以開一個codex sub agent把目前的程式轉成OEP可以用的plugin';
const requests = [colleague, 'Open a sub agent for the tests', 'Start a subagent to port this', 'Use a sub-agent here',
  'Spawn two subagents', '開一個子智能體處理測試', '請委派給其他智能體', 'Delegate the plugin work'];

test('delegation requests offer the on-demand delegation tools, including "sub agent", 「子智能體」 and 「委派」', () => {
  for (const text of requests) {
    const { withheld } = withheldTools([], text);
    for (const name of [listSpecialistsTool, delegateTool]) assert.ok(!withheld.has(name), `${name}: ${text}`);
    assert.ok(asksForDelegation(text), text);
  }
  // A plain turn keeps the tools out of the prompt.
  for (const text of ['OK', 'Explain this function', 'Subagenda for the meeting', '列出子代理商的出貨量']) {
    assert.ok(withheldTools([], text).withheld.has(delegateTool), text);
    assert.ok(!asksForDelegation(text), text);
  }
});

test('the delegation notes are added only for requests and say why and how to fix it in plain words', () => {
  // A helper's name alone offers the tools but is not a request for delegation, so no note is added for it.
  assert.ok(!withheldTools([], 'What does Codex do?').withheld.has(delegateTool));
  assert.ok(!asksForDelegation('What does Codex do?'));
  assert.match(orchestrationOffNote, /orchestration is turned off/);
  assert.match(orchestrationOffNote, /「在專案中協調其他智能體」/);
  assert.match(orchestrationOffNote, /「觸發」/);
  assert.match(orchestrationOffNote, /Never answer that a tool does not exist/);
  const external = externalDelegationNote('codex_cli');
  assert.match(external, /runs on Codex/);
  assert.match(external, /back to LLM Gateway/);
  assert.match(externalDelegationNote('claude_code'), /runs on Claude Code/);
  // Both stay short: they are sent only on a turn that asks for delegation, but should not crowd its prompt.
  for (const note of [orchestrationOffNote, external]) assert.ok(note.length < 600, String(note.length));
});

test('a standing helper block names the first thing the owner has to fix', () => {
  const ready = { installation: 'detected', login: 'signedIn' } as const;
  assert.equal(helperBlock(true, true, ready), undefined);
  assert.equal(helperBlock(false, true, ready), 'read-only-folder');
  assert.equal(helperBlock(true, false, undefined), 'not-checked');
  assert.equal(helperBlock(true, false, { installation: 'missing', login: 'unknown' }), 'not-installed');
  assert.equal(helperBlock(true, false, { installation: 'unsupported', login: 'unknown' }), 'not-installed');
  assert.equal(helperBlock(true, false, { installation: 'detected', login: 'signedOut' }), 'not-signed-in');
  assert.equal(helperBlock(true, false, ready), 'turned-off');
});

test('the notes name every step: a missing project folder, and orchestration turned off behind a helper (review M1)', () => {
  assert.match(noProjectFolderNote, /no project folder/);
  assert.match(noProjectFolderNote, /「專案資料夾」/);
  assert.match(noProjectFolderNote, /Never answer that a tool does not exist/);
  const off = externalDelegationNote('codex_cli', 'orchestration-off');
  assert.match(off, /back to LLM Gateway/);
  assert.match(off, /「在專案中協調其他智能體」/);
  assert.match(externalDelegationNote('codex_cli', 'no-project-folder'), /「專案資料夾」/);
  assert.doesNotMatch(externalDelegationNote('codex_cli'), /「觸發」|「專案資料夾」/);
  for (const note of [noProjectFolderNote, off]) assert.ok(note.length < 800, String(note.length));
});

// Company test PC, OEP 1.0.61 (2026-12-13): the owner asked Main to hand a task to 業務訪談 and Main answered by itself.
const interview = { id: 'agent-interview', name: '業務訪談', delegable: false };
const writer = { id: 'agent-writer', name: 'Report Writer', delegable: true };
const roster = [interview, writer, { id: 'bi', name: 'BI', delegable: true }, { id: 'agent-x', name: 'X', delegable: true }];

test('the owner\'s message names an OEP assistant in the wordings owners use, and only whole Latin names', () => {
  for (const text of ['請業務訪談幫我記錄今天的客戶拜訪', '交給業務訪談', '幫我叫業務訪談助手整理這段逐字稿']) {
    assert.deepEqual(namedAssistants(text, roster), [interview], text);
  }
  assert.deepEqual(namedAssistants('Ask the report writer to draft the summary', roster), [writer]);
  assert.deepEqual(namedAssistants('Ask BI for last month', roster).map(({ id }) => id), ['bi']);
  // A Latin name inside another word, a one-letter name and a plain turn name nobody.
  for (const text of ['Check the BIOS version', 'X marks the spot', '幫我記錄客戶訪談', 'OK']) assert.deepEqual(namedAssistants(text, roster), [], text);
  // A Latin name written inside a Chinese sentence without spaces is still named (review 2026-12-13).
  assert.deepEqual(namedAssistants('請BI幫我查上個月', roster).map(({ id }) => id), ['bi']);
  assert.deepEqual(namedAssistants('請Report Writer幫我寫摘要', roster), [writer]);
  assert.deepEqual(namedAssistants('請BI2幫我查', roster), []);
  // Names with regex characters match literally.
  const special = [{ id: 'cpp', name: 'C++', delegable: true }, { id: 'tw', name: 'Sales (TW)', delegable: true }];
  assert.deepEqual(namedAssistants('請C++幫我看這段', special).map(({ id }) => id), ['cpp']);
  assert.deepEqual(namedAssistants('ask Sales (TW) to call back', special).map(({ id }) => id), ['tw']);
  assert.deepEqual(namedAssistants('ask Sales TW to call back', special), []);
});

test('Main hands work to a named delegable assistant and gives the link to one that works only in its own conversation', () => {
  const gateway = namedAssistantNote([interview, writer], { kind: 'gateway', delegates: true, channel: false });
  assert.match(gateway, /「業務訪談」 is not a delegation target/);
  assert.match(gateway, /do not do that work yourself/);
  assert.match(gateway, /\[業務訪談\]\(\/#assistant=agent-interview\)/);
  assert.match(gateway, /「Report Writer」 \(specialistId agent-writer\).*oep_delegate_to_specialist/);
  assert.match(gateway, /Never answer that such an assistant does not exist/);
  assert.equal(assistantLink('agent-interview'), '/#assistant=agent-interview');
  // Telegram cannot open a workbench link.
  const channel = namedAssistantNote([interview], { kind: 'gateway', delegates: true, channel: true });
  assert.doesNotMatch(channel, /\/#assistant=/);
  assert.match(channel, /Assistants list \(「智能體」\)/);
  // Main with delegation turned off points to the conversation as well.
  assert.match(namedAssistantNote([writer], { kind: 'gateway', delegates: false, channel: false }), /delegation is turned off for Main.*\/#assistant=agent-writer/);
  // An external helper conversation cannot delegate: switch back to LLM Gateway or open the assistant.
  const helper = namedAssistantNote([interview, writer], { kind: 'helper', provider: 'claude_code', channel: false });
  assert.match(helper, /runs on Claude Code, so OEP cannot hand work to it/);
  assert.match(helper, /back to LLM Gateway.*\/#assistant=agent-writer/);
  assert.match(helper, /「業務訪談」 is not a delegation target.*\/#assistant=agent-interview/);
  // Main on an external helper over Telegram: no workbench link and no message-box model picker (review 2026-12-13).
  const helperChannel = namedAssistantNote([interview, writer], { kind: 'helper', provider: 'claude_code', channel: true });
  assert.doesNotMatch(helperChannel, /\/#assistant=|under the message box/);
  assert.match(helperChannel, /default model in OEP on the computer/);
  assert.match(helperChannel, /Assistants list \(「智能體」\)/);
  assert.equal(namedAssistantNote([], { kind: 'gateway', delegates: true, channel: false }), '', 'a plain turn adds nothing');
  for (const note of [gateway, helper]) assert.ok(note.length < 1200, String(note.length));
});

test('a Main helper conversation asked for delegation is not told to choose a project folder', () => {
  const main = externalDelegationNote('claude_code', undefined, true);
  assert.match(main, /Main then hands the work to an OEP assistant/);
  assert.doesNotMatch(main, /project assistant|「專案資料夾」/);
  assert.match(externalDelegationNote('claude_code'), /the project assistant then delegates/);
});
