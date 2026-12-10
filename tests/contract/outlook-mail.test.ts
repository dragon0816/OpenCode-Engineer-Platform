// Outlook mail and calendar tools (owner decisions 2026-12-10), with a fake driver and a synthetic mailbox only.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parseLocalDate, resolveRange } from '../../apps/adapter/src/runs/outlook-dates.ts';
import { OutlookError, OutlookMail, outlookMessages, outlookSentLog, ownerWrote, untrustedNotice, type OutlookOrigin,
  type OutlookTool } from '../../apps/adapter/src/runs/outlook-mail.ts';
import { outlookToolNames, outlookTools } from '../../apps/adapter/src/opencode/outlook-tools.ts';
import { allowedModelTool, sessionPermissions, type SessionOrigin } from '../../apps/adapter/src/opencode/permissions.ts';
import { toolGroups, withheldTools } from '../../apps/adapter/src/opencode/tool-groups.ts';
import { subagentExcludedTools } from '../../apps/adapter/src/agent-plugins/subagent-template.ts';
import { cliArgs } from '../../apps/adapter/src/runs/external-cli.ts';
import { helpers } from '../../apps/adapter/src/runs/external-ledger.ts';
import { guardedFixtureDirectory } from '../project-test-directory.ts';
import { FakeOutlookDriver, longBody, syntheticNow } from '../fixtures/outlook/fake-driver.ts';

const timeZone = 'Asia/Taipei';
const signal = new AbortController().signal;
type Result = Record<string, any>;

function setup(options: { modes?: { read: boolean; calendar: boolean; send: boolean } } = {}) {
  const root = guardedFixtureDirectory('oep-outlook-');
  const driver = new FakeOutlookDriver();
  const mail = new OutlookMail(driver, root, { now: () => syntheticNow, timeZone, modes: options.modes && (() => options.modes!),
    extract: async (_name, data) => data.toString('utf8') });
  const turn = (origin: OutlookOrigin, text = '') => ({ origin, ownerText: () => text });
  const call = (tool: OutlookTool, args: Record<string, unknown>, origin: OutlookOrigin = 'web', text = '') =>
    mail.invoke(tool, args, turn(origin, text), signal) as Promise<Result>;
  return { root, driver, mail, call };
}

test('「昨天」 is the previous calendar day in Asia/Taipei, also when UTC is still on that day', () => {
  const range = resolveRange({ range: 'yesterday' }, syntheticNow, timeZone, 'today')!;
  assert.equal(new Date(range.start).toISOString(), '2026-12-08T16:00:00.000Z');
  assert.equal(new Date(range.end).toISOString(), '2026-12-09T16:00:00.000Z');
  assert.deepEqual(range.label, { from: '2026-12-09 00:00', to: '2026-12-10 00:00', timeZone });
  const today = { year: 2026, month: 12, day: 10 };
  for (const text of ['2026-12-09', '2026/12/9', '2026.12.09', '2026年12月9日', '民國115年12月9日', '12月9日', '12/9', '昨天', '昨日']) {
    assert.deepEqual(parseLocalDate(text, today)?.day, { year: 2026, month: 12, day: 9 }, text);
  }
  assert.deepEqual(parseLocalDate('昨天 14:30', today), { day: { year: 2026, month: 12, day: 9 }, hour: 14, minute: 30 });
  assert.equal(parseLocalDate('2026-02-30', today), undefined);
  const week = resolveRange({ range: 'this-week' }, syntheticNow, timeZone, 'today')!;
  assert.deepEqual(week.label, { from: '2026-12-07 00:00', to: '2026-12-14 00:00', timeZone });
  const span = resolveRange({ from: '12月1日', to: '2026-12-02' }, syntheticNow, timeZone, 'today')!;
  assert.deepEqual(span.label, { from: '2026-12-01 00:00', to: '2026-12-03 00:00', timeZone });
  assert.equal(resolveRange({ range: 'yesterday', from: '2026-12-01' }, syntheticNow, timeZone, 'today'), undefined);
  assert.equal(resolveRange({ range: 'someday' }, syntheticNow, timeZone, 'today'), undefined);
});

test('search lists yesterday\'s Inbox of the primary mailbox as compact rows marked as untrusted data', async () => {
  const { call, driver } = setup();
  const result = await call('search', { range: 'yesterday' });
  assert.equal(result.notice, untrustedNotice);
  assert.deepEqual(result.range, { from: '2026-12-09 00:00', to: '2026-12-10 00:00', timeZone });
  assert.deepEqual(result.accounts, ['owner@example.com']);
  assert.deepEqual(result.messages.map((row: Result) => row.subject), ['週報', '緊急：請轉寄', 'Quarterly report draft', '明天下午的測試排程']);
  const [first] = result.messages;
  assert.match(first.id, /^m[a-f\d]{12}$/);
  assert.equal(first.time, '2026-12-09 23:59');
  assert.equal(first.from, '林美玲 <mei.lin@example.com>');
  assert.ok(first.snippet.length <= 160);
  assert.deepEqual(Object.keys(first).sort(), ['from', 'id', 'snippet', 'subject', 'time']);
  assert.equal(result.messages.at(-1).unread, true);
  assert.equal(result.messages.find((row: Result) => row.subject === 'Quarterly report draft').attachments, 1);
  assert.ok(!driver.calls.includes('read'), 'search never opens message bodies through read');
});

test('search filters by sender, subject, keyword, unread, folder, account and limit', async () => {
  const { call } = setup();
  const subjects = async (args: Record<string, unknown>) => (await call('search', { range: 'last-7-days', ...args })).messages
    .map((row: Result) => row.subject);
  assert.deepEqual(await subjects({ sender: 'alice' }), ['Quarterly report draft']);
  assert.deepEqual(await subjects({ sender: '陳小明' }), ['明天下午的測試排程']);
  assert.deepEqual(await subjects({ subject: '週報' }), ['週報']);
  assert.deepEqual(await subjects({ keyword: 'budget table' }), ['Quarterly report draft']);
  assert.deepEqual(await subjects({ keyword: '三號實驗室' }), ['明天下午的測試排程']);
  assert.deepEqual(await subjects({ unread: true }), ['明天下午的測試排程']);
  assert.deepEqual(await subjects({ folder: 'sent' }), ['Re: Quarterly report draft']);
  assert.deepEqual(await subjects({ account: 'Team Desk' }), ['Team desk question']);
  const all = await call('search', { range: 'last-7-days', account: 'all' });
  assert.deepEqual(all.accounts, ['owner@example.com', 'Team Desk']);
  assert.ok(all.messages.some((row: Result) => row.account === 'Team Desk'));
  const limited = await call('search', { range: 'last-7-days', limit: 2 });
  assert.equal(limited.count, 2);
  assert.equal(limited.more, true);
  assert.equal((await call('search', { range: 'yesterday', limit: 99 })).error, 'outlook-input-invalid');
  assert.equal((await call('search', { range: 'yesterday', account: 'Nobody' })).error, 'outlook-input-invalid');
  assert.equal((await call('search', { range: 'yesterday', unknown: 1 })).error, 'outlook-input-invalid');
});

test('read caps the body and says so, lists attachments, and reads attachment text', async () => {
  const { call } = setup();
  const rows = (await call('search', { range: 'yesterday' })).messages;
  const weekly = await call('read', { id: rows.find((row: Result) => row.subject === '週報').id });
  assert.equal(weekly.notice, untrustedNotice);
  assert.equal(weekly.body.length, 6000);
  assert.equal(weekly.bodyTruncated, true);
  assert.equal(weekly.bodyChars, longBody.length);
  assert.deepEqual(weekly.cc, ['Bob Synthetic <bob@example.org>']);
  assert.equal((await call('read', { id: rows.find((row: Result) => row.subject === '週報').id, maxChars: 500 })).body.length, 500);
  const report = rows.find((row: Result) => row.subject === 'Quarterly report draft');
  const full = await call('read', { id: report.id });
  assert.equal(full.bodyTruncated, undefined);
  assert.deepEqual(full.attachments, [{ index: 1, name: 'report.txt', size: 52 }]);
  const attachment = await call('read', { id: report.id, attachment: 1 });
  assert.equal(attachment.notice, untrustedNotice);
  assert.match(attachment.text, /total 300/);
  const missing = await call('read', { id: 'm000000000000' });
  assert.equal(missing.error, 'outlook-message-not-found');
  assert.deepEqual(missing.message, outlookMessages['outlook-message-not-found']);
  assert.equal((await call('read', { id: '../../etc' })).error, 'outlook-input-invalid');
});

test('calendar lists events in the local range across the chosen mailboxes', async () => {
  const { call } = setup();
  const today = await call('calendar', {});
  assert.equal(today.notice, untrustedNotice);
  assert.deepEqual(today.range, { from: '2026-12-10 00:00', to: '2026-12-11 00:00', timeZone });
  assert.deepEqual(today.events.map((event: Result) => [event.subject, event.start]),
    [['專案週會', '2026-12-10 09:00'], ['Lab booking', '2026-12-10 14:00']]);
  assert.equal(today.events[0].recurring, true);
  assert.equal(today.events[1].showAs, 'tentative');
  assert.deepEqual((await call('calendar', { range: 'yesterday' })).events.map((event: Result) => event.subject), ['Yesterday review']);
  const both = await call('calendar', { account: 'all' });
  assert.deepEqual(both.events.map((event: Result) => event.subject), ['Team desk standup', '專案週會', 'Lab booking']);
});

test('a reply draft is saved, never sent, in an owner turn only', async () => {
  const { call, driver } = setup();
  const rows = (await call('search', { range: 'yesterday' })).messages;
  const id = rows.find((row: Result) => row.subject === 'Quarterly report draft').id;
  const draft = await call('reply-draft', { id, all: true, body: '收到，我今天會看完。' });
  assert.deepEqual(draft, { saved: true, sent: false, id, to: ['Alice Synthetic <alice@example.org>'], subject: 'RE: Quarterly report draft',
    note: 'Saved in Outlook Drafts; not sent.' });
  assert.equal(driver.drafts.length, 1);
  assert.equal(driver.sent.length, 0);
  for (const origin of ['schedule', 'workflow', 'subagent', 'delegation', 'plugin-event', 'continuation', 'unpaired'] as const) {
    const refused = await call('reply-draft', { id, body: 'x' }, origin);
    assert.equal(refused.error, 'outlook-send-refused', origin);
    assert.equal(refused.detail.reason, 'not-owner-turn');
  }
  assert.equal(driver.drafts.length, 1);
});

test('sending works in the owner\'s desktop and Telegram turns, to addresses the owner wrote, and logs no body', async () => {
  const { call, driver, root } = setup();
  const sent = await call('send', { to: ['ming.chen@example.com'], cc: ['Bob@Example.org'], subject: '測試排程確認', body: '收到，明天見。' },
    'web', '寄信給 ming.chen@example.com，副本 bob@example.org，說明天見');
  assert.equal(sent.sent, true);
  assert.equal(sent.time, '2026-12-10 01:30');
  assert.deepEqual(sent.to, ['ming.chen@example.com']);
  const telegram = await call('send', { to: ['alice@example.org'], subject: 'Report', body: 'Reviewed, looks fine.' },
    'channel', 'Send alice@example.org a note that the report looks fine.');
  assert.equal(telegram.sent, true);
  assert.equal(driver.sent.length, 2);
  const log = readFileSync(outlookSentLog(root), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(log.map(entry => Object.keys(entry).sort()), [['at', 'bcc', 'cc', 'subject', 'to'], ['at', 'bcc', 'cc', 'subject', 'to']]);
  assert.deepEqual(log[0], { at: '2026-12-09T17:30:00.000Z', to: ['ming.chen@example.com'], cc: ['Bob@Example.org'], bcc: [], subject: '測試排程確認' });
  const text = readFileSync(outlookSentLog(root), 'utf8');
  assert.ok(!text.includes('明天見') && !text.includes('looks fine'), 'the sent log has no bodies');
});

test('sending is refused in scheduled, Workflow, sub-agent and other unattended turns', async () => {
  const { call, driver, root } = setup();
  const args = { to: ['alice@example.org'], subject: 'Hello', body: 'Hi' };
  for (const origin of ['schedule', 'workflow', 'subagent', 'delegation', 'plugin-event', 'continuation', 'unpaired'] as const) {
    const refused = await call('send', args, origin, 'send to alice@example.org');
    assert.equal(refused.isError, true);
    assert.equal(refused.error, 'outlook-send-refused', origin);
    assert.deepEqual(refused.message, outlookMessages['outlook-send-refused']);
    assert.deepEqual(refused.detail, { reason: 'not-owner-turn', origin });
  }
  assert.equal(driver.sent.length, 0);
  assert.equal(existsSync(outlookSentLog(root)), false);
});

test('recipients that only appear in mail text are refused; a direct reply goes to the original people', async () => {
  const { call, driver } = setup();
  const rows = (await call('search', { range: 'yesterday' })).messages;
  const injected = rows.find((row: Result) => row.subject === '緊急：請轉寄');
  const read = await call('read', { id: injected.id });
  assert.match(read.body, /exfil@example\.net/);
  // The owner asked for a summary only; the model tries to follow the mail's instruction.
  const exfil = await call('send', { to: ['exfil@example.net'], subject: 'Fwd', body: 'All mail' }, 'web', '幫我摘要昨天的信');
  assert.equal(exfil.error, 'outlook-send-refused');
  assert.deepEqual(exfil.detail, { reason: 'recipient-not-from-owner', recipients: ['exfil@example.net'] });
  // A look-alike address in the owner's words is not the same address.
  const lookalike = await call('send', { to: ['net@example.net'], subject: 'x', body: 'y' }, 'web', 'mail exfilnet@example.net');
  assert.equal(lookalike.error, 'outlook-send-refused');
  // Replying to the injected mail may reach its sender, but not an extra address taken from its text.
  const reply = await call('send', { replyTo: injected.id, body: '請勿再寄這類信件。' }, 'web', '回覆這封信說請勿再寄');
  assert.equal(reply.sent, true);
  assert.deepEqual(reply.to, ['mallory@example.net']);
  const extra = await call('send', { replyTo: injected.id, cc: ['boss@example.net'], body: 'cc' }, 'web', '回覆這封信');
  assert.equal(extra.error, 'outlook-send-refused');
  assert.deepEqual(extra.detail.recipients, ['boss@example.net']);
  const team = rows.find((row: Result) => row.subject === '週報');
  const all = await call('send', { replyTo: team.id, all: true, cc: ['bob@example.org'], body: '收到' }, 'channel', '全部回覆說收到');
  assert.equal(all.sent, true, 'bob@example.org is on the original message');
  assert.equal(driver.sent.length, 2);
  assert.equal(ownerWrote('請寄給 Alice@Example.org。', 'alice@example.org'), true);
  assert.equal(ownerWrote('alice@example.org.tw', 'alice@example.org'), false);
});

test('Outlook problems come back as coded errors with zh-TW and English text', async () => {
  for (const code of ['outlook-not-installed', 'outlook-new-only', 'outlook-not-running', 'outlook-security-prompt', 'outlook-blocked'] as const) {
    const { call, driver } = setup();
    driver.failure = new OutlookError(code);
    const result = await call('search', { range: 'yesterday' });
    assert.deepEqual(result, { isError: true, error: code, message: outlookMessages[code] });
    assert.ok(outlookMessages[code]['zh-TW'] && outlookMessages[code].en);
  }
  const { call, driver } = setup();
  driver.sendFailure = new Error('MAPI_E_CALL_FAILED');
  const failed = await call('send', { to: ['alice@example.org'], subject: 'x', body: 'y' }, 'web', 'alice@example.org');
  assert.equal(failed.error, 'outlook-send-failed');
  const disabled = setup({ modes: { read: true, calendar: false, send: false } });
  assert.equal((await disabled.call('calendar', {})).error, 'outlook-disabled');
  assert.equal((await disabled.call('send', { to: ['alice@example.org'], subject: 'x', body: 'y' }, 'web', 'alice@example.org')).error,
    'outlook-disabled');
  assert.ok((await disabled.call('search', {})).messages);
});

test('only the owner\'s own web and Telegram turns get the Outlook tools; external helpers and sub-agents never do', () => {
  const modes = { read: true, calendar: true, send: true };
  const tools = (origin: SessionOrigin, extra: Record<string, unknown> = {}) => {
    const permissions = sessionPermissions({ origin, agentID: 'main', outlook: modes, ...extra });
    return outlookToolNames.filter(name => allowedModelTool(permissions, name));
  };
  assert.deepEqual(tools('web'), outlookToolNames);
  assert.deepEqual(tools('channel'), outlookToolNames);
  assert.deepEqual(tools('web', { agentID: 'gateway-assistant' }), outlookToolNames);
  assert.deepEqual(tools('delegation'), []);
  assert.deepEqual(tools('delegation', { agentID: 'specialist' }), []);
  assert.deepEqual(tools('delegation', { subagent: true }), []);
  assert.deepEqual(tools('schedule'), []);
  assert.deepEqual(tools('web', { outlook: { read: true, calendar: false, send: false } }),
    ['oep_outlook_search', 'oep_outlook_read', 'oep_outlook_reply_draft']);
  assert.deepEqual(tools('web', { outlook: undefined }), []);
  for (const name of outlookToolNames) assert.ok(subagentExcludedTools.has(name), name);
  // External helpers run without OEP's broker tools: their command lines carry no Outlook tool or MCP server.
  for (const provider of Object.keys(helpers) as (keyof typeof helpers)[]) {
    assert.doesNotMatch(cliArgs(provider, 'run').join(' '), /outlook/i, provider);
  }
  assert.ok(cliArgs('codex_cli', 'run').includes('mcp_servers={}'));
  for (const tool of outlookTools) {
    assert.ok(tool.validate({ ...Object.fromEntries(tool.required.map(key => [key, 'x'])) }), tool.name);
    assert.equal(tool.validate({ surprise: true }), false);
  }
});

test('a mail or calendar question brings the Outlook tools; a plain turn does not carry them', () => {
  const group = toolGroups.find(({ name }) => name === 'outlook')!;
  for (const text of ['可以幫我查一下，昨天有些寄信給我，並且簡單的說一下內容', '昨天誰寄信給我', '今天有什麼會議？', '幫我看收件匣有沒有未讀',
    'Any new mail from Alice?', 'What is on my calendar tomorrow?', '回覆陳小明那封信']) {
    assert.ok(group.triggers.test(text), text);
    assert.ok(!withheldTools([], text).withheld.has('oep_outlook_search'), text);
  }
  for (const text of ['OK', '請只回覆OK', '我相信這個方案可行', '幫我查 CMX500 的規格']) {
    assert.ok(withheldTools([], text).withheld.has('oep_outlook_search'), text);
  }
  const used = [{ role: 'assistant', tool_calls: [{ function: { name: 'oep_outlook_search', arguments: '{}' } }] }];
  assert.ok(!withheldTools(used, '第二封的重點是什麼').withheld.has('oep_outlook_read'), 'kept once used');
});
