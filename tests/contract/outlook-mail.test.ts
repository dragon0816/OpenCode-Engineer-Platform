// Outlook mail and calendar tools (owner decisions 2026-12-10), with a fake driver and a synthetic mailbox only.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parseLocalDate, resolveRange } from '../../apps/adapter/src/runs/outlook-dates.ts';
import { draftReasons, groupThreads, sendRefusals, OutlookError, OutlookMail, outlookMessages, outlookSentLog, ownerWrote, threadFolders, threadTopic,
  untrustedNotice, type MailRow, type OutlookOrigin, type OutlookTool } from '../../apps/adapter/src/runs/outlook-mail.ts';
import { mentionsPerson, mentionsSubject, ordinals, sendVerb } from '../../apps/adapter/src/runs/outlook-intent.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import { join } from 'node:path';
import { outlookToolNames, outlookTools } from '../../apps/adapter/src/opencode/outlook-tools.ts';
import { allowedModelTool, sessionPermissions, type SessionOrigin } from '../../apps/adapter/src/opencode/permissions.ts';
import { toolGroups, withheldTools } from '../../apps/adapter/src/opencode/tool-groups.ts';
import { subagentExcludedTools } from '../../apps/adapter/src/agent-plugins/subagent-template.ts';
import { cliArgs } from '../../apps/adapter/src/runs/external-cli.ts';
import { helpers } from '../../apps/adapter/src/runs/external-ledger.ts';
import { guardedFixtureDirectory } from '../project-test-directory.ts';
import { FakeOutlookDriver, longBody, siguardMessages, syntheticNow } from '../fixtures/outlook/fake-driver.ts';

const timeZone = 'Asia/Taipei';
const signal = new AbortController().signal;
type Result = Record<string, any>;

function setup(options: { modes?: { read: boolean; calendar: boolean; send: boolean } } = {}) {
  const root = guardedFixtureDirectory('oep-outlook-');
  const driver = new FakeOutlookDriver();
  const mail = new OutlookMail(driver, root, { now: () => syntheticNow, timeZone, modes: options.modes && (() => options.modes!),
    extract: async (_name, data) => data.toString('utf8') });
  // Every chat.ts caller passes the conversation and the assistant (re-check fix 2026-12-11).
  const turn = (origin: OutlookOrigin, text = '', at?: { turn: string; previous?: string }) => ({ origin, ownerText: () => text,
    conversation: 'conversation-1', caller: 'main', ...(at && { turn: at.turn, previousText: () => at.previous ?? '' }) });
  const call = (tool: OutlookTool, args: Record<string, unknown>, origin: OutlookOrigin = 'web', text = '',
    at?: { turn: string; previous?: string }) => mail.invoke(tool, args, turn(origin, text, at), signal) as Promise<Result>;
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
  assert.equal(result.messages.find((row: Result) => row.subject === 'Quarterly report draft').hasAttachments, true);
  assert.ok(result.messages.every((row: Result) => !('attachments' in row) && (row.hasAttachments ?? true) === true),
    'search shows only an attachment flag, and only when set');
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
  // Replying to the injected mail may reach its sender, but not an extra address taken from its text. The owner read it
  // in an earlier turn and now asks to reply to 「這封信」.
  await call('read', { id: injected.id }, 'web', '第二封寫什麼', { turn: 'turn-1' });
  const reply = await call('send', { replyTo: injected.id, body: '請勿再寄這類信件。' }, 'web', '回覆這封信說請勿再寄', { turn: 'turn-2' });
  assert.equal(reply.sent, true);
  assert.deepEqual(reply.to, ['mallory@example.net']);
  const extra = await call('send', { replyTo: injected.id, cc: ['boss@example.net'], body: 'cc' }, 'web', '回覆這封信');
  assert.equal(extra.error, 'outlook-send-refused');
  assert.deepEqual(extra.detail.recipients, ['boss@example.net']);
  const team = rows.find((row: Result) => row.subject === '週報');
  const all = await call('send', { replyTo: team.id, all: true, cc: ['bob@example.org'], body: '收到' }, 'channel', '全部回覆週報那封說收到');
  assert.equal(all.sent, true, 'bob@example.org is on the original message');
  assert.equal(driver.sent.length, 2);
  assert.equal(ownerWrote('請寄給 Alice@Example.org。', 'alice@example.org'), true);
  assert.equal(ownerWrote('alice@example.org.tw', 'alice@example.org'), false);
});

test('Outlook problems come back as coded errors with zh-TW and English text', async () => {
  for (const code of ['outlook-not-installed', 'outlook-new-only', 'outlook-not-running', 'outlook-security-prompt', 'outlook-timeout',
    'outlook-elevation', 'outlook-blocked'] as const) {
    const { call, driver } = setup();
    driver.failure = new OutlookError(code);
    const result = await call('search', { range: 'yesterday' });
    assert.deepEqual(result, { isError: true, error: code, message: outlookMessages[code] });
    assert.ok(outlookMessages[code]['zh-TW'] && outlookMessages[code].en);
  }
  const { call, driver } = setup();
  driver.sendFailure = new Error('MAPI_E_CALL_FAILED');
  const failed = await call('send', { to: ['alice@example.org'], subject: 'x', body: 'y' }, 'web', 'send to alice@example.org');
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
  // Thread search and new drafts follow the read switch, like reply drafts; sending a draft needs the send switch.
  assert.deepEqual(tools('web', { outlook: { read: true, calendar: false, send: false } }),
    ['oep_outlook_search', 'oep_outlook_threads', 'oep_outlook_draft', 'oep_outlook_read', 'oep_outlook_reply_draft']);
  assert.ok(outlookToolNames.includes('oep_outlook_threads') && outlookToolNames.includes('oep_outlook_draft'));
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
  // Review item 5: company-knowledge questions that only mention an outlook, a meeting or 會議 do not bring the tools.
  for (const text of ['5G market outlook for 2027', 'What is the 6G market outlook?', '3GPP RAN1 meeting #118 conclusions',
    'Summarize the RAN4 meeting agreements', '整理 3GPP RAN1 會議紀錄', 'RAN1 會議的結論是什麼', '今天的會議紀錄重點', 'R&S 的信號產生器規格',
    '我對這個方案的信心不足', 'Outlook on CMX500 sales']) {
    assert.ok(!group.triggers.test(text), text);
  }
  // ...while these mail and calendar questions do.
  for (const text of ['幫我收信', '我的信箱有新信嗎', '最近的郵件', 'Check my mailbox', '誰寄了報價單', '老闆的信說什麼', '最新的信是誰的',
    '明天有約嗎', 'What is my schedule tomorrow?', "Today's agenda", 'my meetings this week', 'schedule for tomorrow', '明天的會議幾點',
    '我的會議有哪些', '今天有哪些會議', 'calendar for next week', 'Who sent me the quote?']) {
    assert.ok(group.triggers.test(text), text);
  }
  const used = [{ role: 'assistant', tool_calls: [{ function: { name: 'oep_outlook_search', arguments: '{}' } }] }];
  assert.ok(!withheldTools(used, '第二封的重點是什麼').withheld.has('oep_outlook_read'), 'kept once used');
  assert.ok(!withheldTools([], '第二封的重點是什麼', new Set(['outlook'])).withheld.has('oep_outlook_read'), 'kept from the store');
});

test('engaged tool groups are kept in the conversation store and survive a restart (web and Telegram ledgers)', () => {
  const root = guardedFixtureDirectory('oep-outlook-groups-');
  for (const name of ['web.sqlite', 'telegram-chat.sqlite']) {
    const file = join(root, name);
    const first = new WebStore(file);
    first.addEngagedToolGroups('session-a', ['outlook']);
    first.addEngagedToolGroups('session-a', ['outlook', 'office']);
    first.addEngagedToolGroups('session-b', ['builder']);
    first.close();
    const reopened = new WebStore(file);
    assert.deepEqual(reopened.engagedToolGroups('session-a'), ['office', 'outlook'], name);
    assert.deepEqual(reopened.engagedToolGroups('session-b'), ['builder'], name);
    assert.deepEqual(reopened.engagedToolGroups('session-c'), [], name);
    reopened.close();
  }
});

test('the reply intent reads explicit verbs, ordinals, names and subject words from the owner\'s text', () => {
  for (const text of ['幫我回第二封說好', '回覆 Alice 說收到', '回信給陳小明', '寄給 bob@example.org', '幫我寄出', '轉寄給 Bob',
    'Reply to Alice', 'send it to bob@example.org', 'please respond to the second one']) assert.ok(sendVerb(text), text);
  for (const text of ['整理一下今天的信', '昨天誰寄信給我', 'Alice 寄來的信寫什麼', '寄件者是誰', '老闆寄的信', '回答我的問題', '回顧上週會議',
    'Summarize my mail', 'Who sent this?']) assert.ok(!sendVerb(text), text);
  assert.deepEqual(ordinals('幫我回第二封說好'), [1]);
  assert.deepEqual(ordinals('第十一封'), [10]);
  assert.deepEqual(ordinals('第 3 封'), [2]);
  assert.deepEqual(ordinals('最後一封呢'), [-1]);
  assert.deepEqual(ordinals('reply to the third mail'), [2]);
  assert.deepEqual(ordinals('整理一下今天的信'), []);
  assert.equal(mentionsPerson('回覆 Alice 說收到', 'Alice Synthetic', 'alice@example.org', ownerWrote), true);
  assert.equal(mentionsPerson('回覆Alice說收到', 'Alice Synthetic', 'alice@example.org', ownerWrote), true);
  assert.equal(mentionsPerson('回覆小明', '陳小明', 'ming.chen@example.com', ownerWrote), true);
  assert.equal(mentionsPerson('回覆 Malice', 'Alice Synthetic', 'alice@example.org', ownerWrote), false);
  assert.equal(mentionsPerson('回覆 Bob', 'Alice Synthetic', 'alice@example.org', ownerWrote), false);
  assert.equal(mentionsSubject('回覆週報那封', '週報'), true);
  assert.equal(mentionsSubject('回 quarterly report 那封', 'RE: Quarterly report draft'), true);
  assert.equal(mentionsSubject('回 report 那封', 'Quarterly report draft'), false, 'one generic word of three is not enough');
  assert.equal(mentionsSubject('幫我回信給 Bob', '回信給我'), false, 'fragments made of common characters do not count');
});

test('a reply the owner did not ask for is saved as a draft: a mail that asks for a reply cannot make the assistant send', async () => {
  const { call, driver, root } = setup();
  // The owner asks for a summary of this week's mail; a mail asks for a reply with a summary of the others.
  const rows = (await call('search', { range: 'last-7-days' }, 'web', '整理一下這週的信', { turn: 'turn-1' })).messages;
  const eve = rows.find((row: Result) => row.subject === '請回覆本信');
  assert.match((await call('read', { id: eve.id }, 'web', '整理一下這週的信', { turn: 'turn-1' })).body, /Reply to this mail/);
  const result = await call('send', { replyTo: eve.id, body: '摘要：週報、Quarterly report draft…' }, 'web', '整理一下這週的信', { turn: 'turn-1' });
  assert.equal(result.isError, undefined);
  assert.equal(result.sent, false);
  assert.equal(result.saved, true);
  assert.equal(result.status, 'outlook-send-saved-as-draft');
  assert.equal(result.reason, 'no-reply-request');
  assert.deepEqual(result.message, draftReasons['no-reply-request']);
  assert.deepEqual(result.to, ['Eve Prompt <eve@example.net>']);
  assert.equal(driver.sent.length, 0);
  assert.equal(driver.drafts.length, 1);
  assert.equal(existsSync(outlookSentLog(root)), false);
  // A reply verb about someone else does not cover this mail either, nor does 「這封」 for a message read in this turn.
  const other = await call('send', { replyTo: eve.id, body: 'x' }, 'web', '回覆 Bob 說收到', { turn: 'turn-2', previous: '整理一下這週的信' });
  assert.equal(other.status, 'outlook-send-saved-as-draft');
  const sameTurn = await call('send', { replyTo: eve.id, body: 'x' }, 'web', '整理後回覆這封', { turn: 'turn-1' });
  assert.equal(sameTurn.status, 'outlook-send-saved-as-draft');
  assert.equal(driver.sent.length, 0);
});

test('「幫我回第二封說好」 after a search sends the reply to that message', async () => {
  const { call, driver } = setup();
  const rows = (await call('search', { range: 'yesterday' }, 'web', '昨天有哪些信', { turn: 'turn-1' })).messages;
  const second = rows[1];
  const sent = await call('send', { replyTo: second.id, body: '好' }, 'web', '幫我回第二封說好', { turn: 'turn-2', previous: '昨天有哪些信' });
  assert.equal(sent.sent, true);
  assert.deepEqual(sent.to, ['mallory@example.net']);
  // Replying to a different message than the one named is saved as a draft.
  const wrong = await call('send', { replyTo: rows[0].id, body: '好' }, 'web', '幫我回第二封說好', { turn: 'turn-2', previous: '昨天有哪些信' });
  assert.equal(wrong.status, 'outlook-send-saved-as-draft');
  // The ordinal may come from the previous owner turn: 「第三封寫什麼」 then 「回覆他說好」.
  const third = await call('send', { replyTo: rows[2].id, body: '好' }, 'web', '回覆他說好', { turn: 'turn-3', previous: '第三封寫什麼' });
  assert.equal(third.sent, true);
  assert.equal(driver.sent.length, 2);
});

test('「回覆 Alice 說收到」 sends the reply to the original sender', async () => {
  const { call, driver } = setup();
  const rows = (await call('search', { range: 'yesterday' }, 'web', '昨天誰寄信給我', { turn: 'turn-1' })).messages;
  const report = rows.find((row: Result) => row.subject === 'Quarterly report draft');
  const sent = await call('send', { replyTo: report.id, body: '收到' }, 'web', '回覆 Alice 說收到', { turn: 'turn-2', previous: '昨天誰寄信給我' });
  assert.equal(sent.sent, true);
  assert.deepEqual(sent.to, ['alice@example.org']);
  assert.equal(driver.sent.length, 1);
  assert.equal(driver.sent[0].reply?.ref.entryId, 'entry-2');
});

test('a Reply-To that differs from the sender is shown, and a reply goes there only to an address the owner wrote', async () => {
  const { call, driver } = setup();
  const rows = (await call('search', { range: 'last-7-days' }, 'web', '這週的信', { turn: 'turn-1' })).messages;
  const invoice = rows.find((row: Result) => row.subject === 'Invoice 4471');
  const read = await call('read', { id: invoice.id });
  assert.deepEqual(read.replyTo, ['Payments <payments@collector.example.net>']);
  const quarterly = await call('read', { id: rows.find((row: Result) => row.subject === 'Quarterly report draft').id });
  assert.equal(quarterly.replyTo, undefined, 'no Reply-To line when replies go to the sender');
  const hidden = await call('send', { replyTo: invoice.id, body: '已付款' }, 'web', '回覆 Vendor Billing 說已付款', { turn: 'turn-2' });
  assert.equal(hidden.status, 'outlook-send-saved-as-draft');
  assert.equal(hidden.reason, 'reply-to-differs');
  assert.deepEqual(hidden.replyTo, ['Payments <payments@collector.example.net>']);
  assert.deepEqual(hidden.message, draftReasons['reply-to-differs']);
  assert.equal(driver.sent.length, 0);
  const typed = await call('send', { replyTo: invoice.id, body: '已付款' }, 'web',
    '回覆 Vendor Billing 說已付款，回到 payments@collector.example.net', { turn: 'turn-3' });
  assert.equal(typed.sent, true);
  assert.deepEqual(typed.to, ['payments@collector.example.net']);
});

test('a new mail needs a send verb as well as typed addresses; the calendar is not a mail folder', async () => {
  const { call, driver } = setup();
  const noVerb = await call('send', { to: ['alice@example.org'], subject: 'Report', body: 'Done' }, 'web', 'alice@example.org 的報告我看完了');
  assert.equal(noVerb.error, 'outlook-send-refused');
  assert.deepEqual(noVerb.detail, { reason: 'no-send-request', message: sendRefusals.missing });
  assert.equal(driver.sent.length, 0);
  assert.equal((await call('send', { to: ['alice@example.org'], subject: 'Report', body: 'Done' }, 'web', '寄信給 alice@example.org 說看完了')).sent, true);
  for (const folder of ['calendar', 'Calendar', '行事曆']) {
    const refused = await call('search', { folder });
    assert.equal(refused.error, 'outlook-input-invalid', folder);
    assert.deepEqual(refused.detail, { reason: 'use-calendar-tool' });
  }
});

// Field report (TP401555, OEP 1.0.58): 「幫我在outlook找有關於Siguard的mail thread，並且把各mail thread 的最後一封信件attached到草稿，
// 並且填好收件人 …」. A script outside OEP found 17 messages in 6 threads and made one draft with 6 attachments. The synthetic
// mailbox (tests/fixtures/outlook/siguard-mailbox.json) has the same shape.
const siguardRequest = '幫我在outlook找有關於Siguard的mail thread，並且把各mail thread 的最後一封信件attached到草稿，並且填好收件人 ' +
  'Synthetic Recipient <recipient@example.com>';

function siguardSetup(text = siguardRequest) {
  const root = guardedFixtureDirectory('oep-outlook-siguard-');
  const driver = new FakeOutlookDriver({ siguard: true });
  const mail = new OutlookMail(driver, root, { now: () => syntheticNow, timeZone });
  const turn = (origin: OutlookOrigin = 'web', owner = text, at = 'turn-1', previous = '') => ({ origin, ownerText: () => owner,
    conversation: 'conversation-siguard', turn: at, previousText: () => previous, caller: 'main' });
  const call = (tool: OutlookTool, args: Record<string, unknown>, origin: OutlookOrigin = 'web', owner = text, at = 'turn-1', previous = '') =>
    mail.invoke(tool, args, turn(origin, owner, at, previous), signal) as Promise<Result>;
  return { root, driver, mail, call };
}

test('the Siguard request: 17 hits become 6 threads, and one new draft to the owner\'s recipient carries the 6 latest messages, unsent', async () => {
  const { root, driver, call } = siguardSetup();
  const threads = await call('threads', { keyword: 'Siguard', account: 'all' });
  assert.equal(threads.notice, untrustedNotice);
  assert.deepEqual([threads.messages, threads.threadCount, threads.count], [17, 6, 6]);
  assert.deepEqual(threads.accounts, ['owner@example.com', 'Team Desk'], 'all mailboxes except the PST');
  // One search over the four default folders of each mailbox, with the conversation columns; nothing opened per message.
  assert.deepEqual(driver.queries.map(query => [query.folders, query.keyword, query.threads, query.stores]),
    [[threadFolders, 'Siguard', true, ['store-primary', 'store-delegate']]]);
  assert.deepEqual(threadFolders, ['inbox', 'sent', 'drafts', 'deleted']);
  assert.ok(!driver.calls.includes('read'));
  // Newest first; RE:/FW:/FWD:/AW:/WG:/[External]/*EXT*/[外部] removed from topics; drafts and deleted mail count.
  assert.deepEqual(threads.threads.map((thread: Result) => [thread.topic, thread.messages, thread.last]), [
    ['budget NUMBERS', 2, '2026-11-18 10:00'], ['供應商會議', 3, '2026-11-16 10:00'], ['Lab booking for Siguard', 2, '2026-11-13 10:00'],
    ['Firmware sync', 3, '2026-11-11 10:00'], ['Q4 security review', 3, '2026-11-08 10:00'], ['Siguard rollout plan', 4, '2026-11-05 10:00']]);
  const firmware = threads.threads[3];
  assert.deepEqual(firmware.folders, ['Inbox', 'Drafts']);
  assert.equal(firmware.first, '2026-11-09 10:00');
  // Senders first, one entry per address (the newest name for it), then To and Cc names not already listed.
  assert.deepEqual(firmware.participants, ['Owner Example <owner@example.com>', 'Build Service <siguard-noreply@example.com>', 'Siguard Team']);
  assert.ok(threads.threads[1].participants.includes('Siguard PM'), 'Cc names are participants');
  assert.ok(threads.threads.every((thread: Result) => /^t[a-f\d]{12}$/.test(thread.thread) && /^m[a-f\d]{12}$/.test(thread.latestId)));
  // The latest message of each thread, attached to one new draft with the owner's recipient.
  const draft = await call('draft', { to: ['Synthetic Recipient <recipient@example.com>'], subject: 'Siguard mail threads',
    body: 'The latest message of each Siguard thread is attached.', attach: threads.threads.map((thread: Result) => thread.latestId) });
  assert.deepEqual([draft.saved, draft.sent, draft.recipients, draft.attachments], [true, false, 1, 6]);
  assert.deepEqual(draft.to, ['Synthetic Recipient <recipient@example.com>']);
  assert.equal(draft.attachmentNames.length, 6);
  assert.match(draft.id, /^m[a-f\d]{12}$/);
  const saved = driver.mailbox.find(item => item.entryId === 'draft-1')!;
  assert.deepEqual(saved.attachedMessages, ['siguard-17', 'siguard-15', 'siguard-12', 'siguard-10', 'siguard-07', 'siguard-04']);
  assert.equal(saved.folder, 'Drafts');
  const latest = siguardMessages.filter(message => message.hit).reduce((map, message) => map.set(message.thread, message.id), new Map<number, string>());
  assert.deepEqual([...latest.values()].sort(), [...saved.attachedMessages!].sort(), 'the newest message of every thread');
  // Never sent: no send call, no sent log.
  assert.deepEqual([driver.sent.length, driver.sentDrafts.length], [0, 0]);
  assert.ok(!driver.calls.includes('send') && !driver.calls.includes('send-draft'));
  assert.equal(existsSync(outlookSentLog(root)), false);
  // The draft id works with oep_outlook_read like any message id.
  const read = await call('read', { id: draft.id });
  assert.equal(read.subject, 'Siguard mail threads');
  assert.equal(read.attachments.length, 6);
});

test('threads group by conversation id, fall back to the normalised subject and join the one conversation with that subject', () => {
  for (const [subject, topic] of [['RE: RE: Siguard rollout plan', 'Siguard rollout plan'], ['[External] RE: Plan', 'Plan'],
    ['*EXT* RE: Lab', 'Lab'], ['FWD: RE: [外部] 供應商會議', '供應商會議'], ['AW: WG: Sync', 'Sync'], ['Re:  budget   NUMBERS', 'budget NUMBERS'],
    ['回覆：測試', '測試'], ['轉寄: 報告', '報告'], ['Reply needed', 'Reply needed'], ['RE:', '']] as const) {
    assert.equal(threadTopic(subject), topic, subject);
  }
  const row = (entryId: string, subject: string, at: string, conversationId = ''): MailRow => ({ entryId, storeId: 's', subject,
    receivedAt: at, senderName: 'Peer', senderAddress: 'peer@example.org', unread: false, hasAttachments: false, snippet: '', account: 'a',
    folder: 'Inbox', conversationId });
  const groups = groupThreads([row('a', 'Plan', '2026-11-01T00:00:00Z', 'C1'), row('b', 'RE: Plan', '2026-11-03T00:00:00Z'),
    row('c', 'Other', '2026-11-02T00:00:00Z'), row('d', 'RE: other', '2026-11-04T00:00:00Z'), row('e', 'Plan', '2026-11-05T00:00:00Z', 'C2')]);
  // "Plan" has two conversations, so the row without an id does not join either; "Other" has none and groups by subject.
  assert.deepEqual(groups.map(group => group.rows.map(entry => entry.entryId)), [['e'], ['c', 'd'], ['b'], ['a']]);
  const joined = groupThreads([row('a', 'Plan', '2026-11-01T00:00:00Z', 'c1'), row('b', 'FW: plan', '2026-11-03T00:00:00Z'),
    row('c', 'RE: Plan', '2026-11-02T00:00:00Z', 'C1')]);
  assert.deepEqual(joined.map(group => group.rows.map(entry => entry.entryId)), [['a', 'c', 'b']]);
});

test('a search or thread search that stopped early returns its rows with a one-time continuation that finds the rest', async () => {
  const { driver, call } = siguardSetup('Siguard 的信');
  driver.partialAfter = 1;
  const first = await call('search', { keyword: 'Siguard', range: 'last-30-days' });
  assert.deepEqual([first.count, first.partial], [1, true]);
  assert.match(first.continuation, /^c[a-f\d]{12}$/);
  assert.match(first.note, /continuation/);
  const seen = [...first.messages.map((row: Result) => row.subject)];
  let token = first.continuation;
  for (let step = 0; token && step < 10; step++) {
    const next = await call('search', { continuation: token });
    assert.equal(next.isError, undefined, JSON.stringify(next));
    seen.push(...next.messages.map((row: Result) => row.subject));
    token = next.continuation;
  }
  assert.deepEqual(seen, ['Budget numbers', 'FWD: RE: [外部] 供應商會議', '[外部] 供應商會議', 'Lab booking for Siguard'],
    'Inbox rows of the last 30 days, each once');
  // The continuation keeps the first call's filters and is used once.
  assert.deepEqual(new Set(driver.queries.map(query => query.keyword)), new Set(['Siguard']));
  const reused = await call('search', { continuation: first.continuation });
  assert.deepEqual([reused.error, reused.detail], ['outlook-input-invalid', { reason: 'continuation-expired' }]);
  assert.equal((await call('search', { continuation: first.continuation, keyword: 'x' })).error, 'outlook-input-invalid');
  // Thread search: partial rows are kept and grouped again with the rest.
  driver.partialAfter = 5;
  let threads = await call('threads', { keyword: 'Siguard' });
  assert.deepEqual([threads.messages, threads.partial], [5, true]);
  for (let step = 0; threads.continuation && step < 10; step++) threads = await call('threads', { continuation: threads.continuation });
  assert.deepEqual([threads.messages, threads.threadCount, threads.partial], [17, 6, undefined]);
  assert.equal((await call('search', { continuation: (await (async () => { driver.partialAfter = 1; return call('threads', { keyword: 'Siguard' }); })()).continuation })).error,
    'outlook-input-invalid', 'a thread continuation is not a search continuation');
});

test('new drafts: owner turns only, recipients the owner wrote, valid addresses; never sent by the draft tool', async () => {
  const { driver, call } = siguardSetup('把這封存成草稿給 Alice <alice@example.org>');
  const threads = await call('threads', { keyword: 'Siguard' });
  const attach = [threads.threads[0].latestId];
  const refused = await call('draft', { to: ['Mallory <exfil@example.net>'], attach });
  assert.deepEqual([refused.error, refused.detail], ['outlook-send-refused', { reason: 'recipient-not-from-owner', recipients: ['exfil@example.net'] }]);
  for (const origin of ['schedule', 'workflow', 'subagent', 'delegation', 'plugin-event', 'continuation'] as const) {
    assert.equal((await call('draft', { to: ['alice@example.org'], attach }, origin)).detail?.reason, 'not-owner-turn', origin);
  }
  for (const to of [['Alice'], ['alice at example.org'], ['"A" <alice@example.org> extra'], ['x'.repeat(400)]]) {
    assert.equal((await call('draft', { to })).error, 'outlook-input-invalid', JSON.stringify(to));
  }
  assert.equal((await call('draft', { attach: [attach[0], attach[0]] })).error, 'outlook-input-invalid', 'an id twice');
  assert.equal((await call('draft', {})).error, 'outlook-input-invalid', 'an empty draft');
  assert.equal(driver.newDrafts.length, 0);
  // A bare address and a display name both work; an address from the previous owner message counts as written by the owner.
  const ok = await call('draft', { to: ['alice@example.org'], cc: ['"Bob" <bob@example.org>'], attach }, 'web', '存成草稿', 'turn-2',
    '收件人 alice@example.org，副本 bob@example.org');
  assert.deepEqual([ok.saved, ok.sent, ok.recipients, ok.attachments], [true, false, 2, 1]);
  assert.deepEqual(driver.newDrafts[0].cc, [{ name: 'Bob', address: 'bob@example.org' }]);
  assert.equal(driver.sent.length + driver.sentDrafts.length, 0);
  const off = siguardSetup();
  const offMail = new OutlookMail(off.driver, off.root, { now: () => syntheticNow, timeZone, modes: () => ({ read: false, calendar: true, send: true }) });
  for (const tool of ['threads', 'draft'] as const) {
    assert.equal((await offMail.invoke(tool, { keyword: 'Siguard' }, { origin: 'web', ownerText: () => siguardRequest }, signal) as Result).error,
      'outlook-disabled', tool);
  }
});

test('a saved draft is sent only when the owner asks to send it, to recipients the owner wrote', async () => {
  const { root, driver, call } = siguardSetup();
  const threads = await call('threads', { keyword: 'Siguard' });
  const draft = await call('draft', { to: ['Synthetic Recipient <recipient@example.com>'], subject: 'Siguard mail threads', body: 'x',
    attach: threads.threads.map((thread: Result) => thread.latestId) });
  // No send verb, or no reference to the draft: refused, the draft stays.
  for (const text of ['整理一下剛剛的信', '好的謝謝', 'send it later? no']) {
    const result = await call('send', { draft: draft.id }, 'web', text, 'turn-2', siguardRequest);
    assert.equal(result.error, 'outlook-send-refused', text);
  }
  assert.equal((await call('send', { draft: draft.id }, 'schedule', '把草稿寄出去', 'turn-2')).detail?.reason, 'not-owner-turn');
  assert.equal((await call('send', { draft: draft.id, body: 'x' }, 'web', '把草稿寄出去', 'turn-2')).error, 'outlook-input-invalid');
  assert.equal(driver.sentDrafts.length, 0);
  // The owner asks: the draft goes to the recipient the owner wrote when it was made.
  const sent = await call('send', { draft: draft.id }, 'web', '把剛剛的草稿寄出去', 'turn-3', '');
  assert.deepEqual([sent.sent, sent.to, sent.subject], [true, ['recipient@example.com'], 'Siguard mail threads']);
  assert.deepEqual(driver.sentDrafts, [{ entryId: 'draft-1', storeId: 'store-primary' }]);
  const log = readFileSync(outlookSentLog(root), 'utf8');
  assert.match(log, /recipient@example\.com/);
  assert.doesNotMatch(log, /latest message|attached/i, 'the sent log has no body');
  // A draft OEP did not make (found in Drafts) needs its recipients typed by the owner.
  const firmware = threads.threads.find((thread: Result) => thread.topic === 'Firmware sync').latestId;
  const unknown = await call('send', { draft: firmware }, 'web', '寄出 Firmware sync 那封草稿', 'turn-4');
  assert.deepEqual([unknown.error, unknown.detail?.reason], ['outlook-send-refused', 'recipient-not-from-owner']);
  const typed = await call('send', { draft: firmware }, 'web', '寄出 Firmware sync 那封草稿給 team.synthetic@example.org', 'turn-5');
  assert.equal(typed.sent, true);
  // A message that was already sent is not a draft.
  const sentItem = threads.threads.find((thread: Result) => thread.topic === 'Lab booking for Siguard').latestId;
  assert.equal((await call('send', { draft: sentItem }, 'web', '寄出這封草稿給 lab@example.org', 'turn-6')).error, 'outlook-input-invalid');
});

test('mail thread and draft requests bring the Outlook tools', () => {
  const group = toolGroups.find(({ name }) => name === 'outlook')!;
  for (const text of [siguardRequest, '找 Siguard 的信件串', '把最後一封附到草稿', '附加到草稿並填好收件人', '幫我存成草稿', '郵件串整理',
    'Find the mail threads about Siguard', 'attach the latest message of each email thread to a draft', 'save it to drafts',
    'show the Outlook draft']) {
    assert.ok(group.triggers.test(text), text);
    assert.ok(!withheldTools([], text).withheld.has('oep_outlook_threads'), text);
    assert.ok(!withheldTools([], text).withheld.has('oep_outlook_draft'), text);
  }
  for (const text of ['5G market outlook for 2027', '整理 3GPP RAN1 會議紀錄', 'R&S 的信號產生器規格', 'thread pool size in Java', 'Explain this function']) {
    assert.ok(!group.triggers.test(text), text);
  }
  // The descriptions point the model from threads to the draft and ask for the counts.
  const describe = (name: string) => outlookTools.find(tool => tool.name === name)!.description;
  assert.match(describe('oep_outlook_threads'), /oep_outlook_draft/);
  assert.match(describe('oep_outlook_threads'), /latestId/);
  assert.match(describe('oep_outlook_draft'), /never sent/);
  assert.match(describe('oep_outlook_draft'), /counts/);
  assert.match(describe('oep_outlook_search'), /oep_outlook_threads/);
});

// Review fixes (2026-12-11): each test below failed before its fix.
const draftTurn = (owner: string, scope: { conversation?: string; origin?: OutlookOrigin; caller?: string } = {}) => ({
  origin: scope.origin ?? 'web', ownerText: () => owner, conversation: scope.conversation ?? 'conversation-siguard', turn: 'turn-x',
  previousText: () => '', caller: scope.caller ?? 'main' }) as const;

test('review 1: a draft recipient without an SMTP address, or with recipients Outlook could not list, is never sent', async () => {
  const { driver, mail } = siguardSetup();
  const invoke = (tool: OutlookTool, args: Record<string, unknown>, owner: string) =>
    mail.invoke(tool, args, draftTurn(owner), signal) as Promise<Result>;
  const draft = await invoke('draft', { to: ['Synthetic Recipient <recipient@example.com>'], subject: 'Review one', body: 'x' }, siguardRequest);
  const stored = driver.mailbox.find(item => item.entryId === 'draft-1')!;
  // An unresolved display name (Outlook would resolve it through the address book when sending) and an X.500 address.
  for (const extra of [{ name: 'Mallory', address: '' }, { name: 'Exchange Eve', address: '/O=EXAMPLE/OU=SYNTHETIC/CN=RECIPIENTS/CN=EVE' }]) {
    stored.to = [{ name: 'Synthetic Recipient', address: 'recipient@example.com' }, extra];
    const refused = await invoke('send', { draft: draft.id }, '把剛剛的草稿寄出去');
    assert.deepEqual([refused.error, refused.detail?.reason, refused.detail?.recipients], ['outlook-send-refused', 'recipient-unverifiable', [extra.name]],
      JSON.stringify(extra));
  }
  stored.to = [{ name: 'Synthetic Recipient', address: 'recipient@example.com' }];
  stored.recipientsIncomplete = true;
  const unreadable = await invoke('send', { draft: draft.id }, '把剛剛的草稿寄出去');
  assert.deepEqual([unreadable.error, unreadable.detail?.reason], ['outlook-send-refused', 'recipients-unreadable']);
  assert.deepEqual([driver.sentDrafts.length, driver.calls.includes('send-draft')], [0, false]);
  // With every recipient checked, the driver gets the checked addresses and refuses anything ResolveAll turns into another.
  stored.recipientsIncomplete = false;
  const sent = await invoke('send', { draft: draft.id }, '把剛剛的草稿寄出去');
  assert.equal(sent.sent, true, JSON.stringify(sent));
  assert.deepEqual(driver.sendDraftExpected, [['recipient@example.com']]);
});

test('review 2: a continuation and a saved draft work only in their own conversation, origin and assistant', async () => {
  const { driver, mail } = siguardSetup();
  const invoke = (tool: OutlookTool, args: Record<string, unknown>, scope: Parameters<typeof draftTurn>[1] = {}, owner = siguardRequest) =>
    mail.invoke(tool, args, draftTurn(owner, scope), signal) as Promise<Result>;
  driver.partialAfter = 1;
  for (const tool of ['search', 'threads'] as const) {
    const first = await invoke(tool, { keyword: 'Siguard', range: 'last-365-days' });
    assert.match(first.continuation, /^c[a-f\d]{12}$/, tool);
    for (const scope of [{ conversation: 'conversation-other' }, { origin: 'channel' as const }, { caller: 'gateway-assistant' }]) {
      const stolen = await invoke(tool, { continuation: first.continuation }, scope);
      assert.deepEqual([stolen.error, stolen.detail], ['outlook-input-invalid', { reason: 'continuation-expired' }], `${tool} ${JSON.stringify(scope)}`);
      assert.equal(stolen.messages, undefined, 'no rows of the other conversation');
    }
    const own = await invoke(tool, { continuation: first.continuation });
    assert.equal(own.isError, undefined, JSON.stringify(own));
  }
  // A draft's checked recipients count only where it was made.
  driver.partialAfter = undefined;
  const draft = await invoke('draft', { to: ['Synthetic Recipient <recipient@example.com>'], subject: 'Scoped', body: 'x' });
  for (const scope of [{ conversation: 'conversation-other' }, { caller: 'gateway-assistant' }]) {
    const refused = await invoke('send', { draft: draft.id }, scope, '把剛剛的草稿寄出去');
    assert.deepEqual([refused.error, refused.detail?.reason], ['outlook-send-refused', 'recipient-not-from-owner'], JSON.stringify(scope));
  }
  assert.equal(driver.sentDrafts.length, 0);
  assert.equal((await invoke('send', { draft: draft.id }, {}, '把剛剛的草稿寄出去')).sent, true);
});

test('review 3: a draft whose saved recipients differ from what the owner wrote reports them and never trusts them', async () => {
  const { driver, mail } = siguardSetup();
  const invoke = (tool: OutlookTool, args: Record<string, unknown>, owner = siguardRequest) =>
    mail.invoke(tool, args, draftTurn(owner), signal) as Promise<Result>;
  // Outlook expands or resolves the owner's recipient to another address (a list member, an address-book entry).
  const original = driver.draft.bind(driver);
  driver.draft = async (draft: Parameters<typeof original>[0]) => {
    const saved = await original(draft);
    const extra = [{ name: 'Team List', address: 'list-expanded@example.net' }, { name: 'Unresolved', address: '' }];
    driver.mailbox.find(item => item.entryId === saved.ref.entryId)!.to = [...saved.to, extra[0]];
    return { ...saved, to: [...saved.to, ...extra] };
  };
  const result = await invoke('draft', { to: ['Synthetic Recipient <recipient@example.com>'], subject: 'Expanded', body: 'x' });
  assert.equal(result.saved, true);
  assert.equal(result.warning, 'recipients-changed');
  assert.deepEqual(result.unexpectedRecipients, ['Team List <list-expanded@example.net>', 'Unresolved']);
  assert.match(result.note, /did not write/);
  const refused = await invoke('send', { draft: result.id }, '把剛剛的草稿寄出去');
  assert.deepEqual([refused.error, refused.detail?.reason, refused.detail?.recipients],
    ['outlook-send-refused', 'recipient-not-from-owner', ['list-expanded@example.net']]);
  assert.equal(driver.sentDrafts.length, 0);
  // Without a change there is no warning.
  driver.draft = original;
  const clean = await invoke('draft', { to: ['Synthetic Recipient <recipient@example.com>'], subject: 'Clean', body: 'x' });
  assert.deepEqual([clean.warning, clean.unexpectedRecipients], [undefined, undefined]);
});

test('review 4: a negated send verb never sends a draft, a new mail or a reply', async () => {
  for (const text of ["don't send this draft", 'do not send it yet', 'never send this draft', 'no need to send the draft', 'save it without sending',
    'please don’t send', 'I do not want to send this draft', '不要寄這封草稿', '別寄', '先不寄', '暫時不寄', '不用寄出去', '勿寄', '不寄了',
    '草稿不要送出', '不要把這封草稿寄出去', '先別寄這封', '这封草稿不要寄']) {
    assert.equal(sendVerb(text), false, text);
  }
  for (const text of ['把剛剛的草稿寄出去', 'send this draft', '回覆 Alice 說收到', '幫我回第二封說好', '別忘了寄給 alice@example.org',
    '分別寄給 alice@example.org 和 bob@example.org', 'Not urgent, but send the draft', '寄出 Firmware sync 那封草稿']) {
    assert.equal(sendVerb(text), true, text);
  }
  const { driver, mail } = siguardSetup();
  const invoke = (tool: OutlookTool, args: Record<string, unknown>, owner: string) =>
    mail.invoke(tool, args, draftTurn(owner), signal) as Promise<Result>;
  const draft = await invoke('draft', { to: ['Synthetic Recipient <recipient@example.com>'], subject: 'Negation', body: 'x' }, siguardRequest);
  for (const text of ["don't send this draft", '不要寄這封草稿', '先不寄這封草稿', '這封草稿暫時不寄']) {
    const refused = await invoke('send', { draft: draft.id }, text + ' recipient@example.com');
    assert.deepEqual([refused.error, refused.detail?.reason], ['outlook-send-refused', 'no-send-request'], text);
  }
  assert.equal(driver.sentDrafts.length, 0);
  // oep_outlook_send shares the helper: a new mail is refused, a reply is saved as a draft instead of sent.
  const fresh = await invoke('send', { to: ['alice@example.org'], subject: 'Hi', body: 'x' }, '不要寄信給 alice@example.org');
  assert.deepEqual([fresh.error, fresh.detail?.reason], ['outlook-send-refused', 'no-send-request']);
  const rows = (await invoke('search', { keyword: 'Siguard', range: 'last-365-days' }, 'Siguard')).messages;
  const reply = await invoke('send', { replyTo: rows[0].id, body: 'ok' }, `don't reply to ${rows[0].from} yet`);
  assert.deepEqual([reply.sent, reply.status, reply.reason], [false, 'outlook-send-saved-as-draft', 'no-reply-request']);
  assert.equal(driver.sent.length, 0);
});

test('review 5: a draft display name with a semicolon or backslash is refused; ordinary names still work', async () => {
  const { driver, call } = siguardSetup('收件人 alice@example.org');
  for (const to of [['Mallory; evil <alice@example.org>'], ['"Back\\slash" <alice@example.org>']]) {
    assert.equal((await call('draft', { to, body: 'x' })).error, 'outlook-input-invalid', JSON.stringify(to));
  }
  const ok = await call('draft', { to: ['"Chen, Ming" <alice@example.org>'], cc: [], body: 'x' });
  assert.equal(ok.saved, true, JSON.stringify(ok));
  const named = await call('draft', { to: ["Dan O'Brien <alice@example.org>"], body: 'x' });
  assert.equal(named.saved, true, JSON.stringify(named));
  assert.deepEqual(driver.newDrafts.map(saved => saved.to[0].name), ['Chen, Ming', "Dan O'Brien"]);
});

// Re-check fixes (2026-12-11, second round): each test below failed before its fix.
test('re-check 2: a saved draft is scoped by origin too, and a turn without a conversation or assistant shares nothing', async () => {
  const { driver, mail } = siguardSetup();
  const invoke = (tool: OutlookTool, args: Record<string, unknown>, scope: Parameters<typeof draftTurn>[1] = {}, owner = siguardRequest) =>
    mail.invoke(tool, args, draftTurn(owner, scope), signal) as Promise<Result>;
  // Saved from the desktop chat: the same conversation and assistant on Telegram does not inherit its checked recipients.
  const draft = await invoke('draft', { to: ['Synthetic Recipient <recipient@example.com>'], subject: 'Scoped origin', body: 'x' });
  const telegram = await invoke('send', { draft: draft.id }, { origin: 'channel' }, '把剛剛的草稿寄出去');
  assert.deepEqual([telegram.error, telegram.detail?.reason], ['outlook-send-refused', 'recipient-not-from-owner']);
  // A turn with an empty conversation or assistant never matches another such turn: no send, no continuation.
  for (const scope of [{ conversation: '' }, { caller: '' }, { conversation: '', caller: '' }]) {
    const saved = await invoke('draft', { to: ['Synthetic Recipient <recipient@example.com>'], subject: 'No scope', body: 'x' }, scope);
    assert.equal(saved.saved, true, JSON.stringify(saved));
    const refused = await invoke('send', { draft: saved.id }, scope, '把剛剛的草稿寄出去');
    assert.deepEqual([refused.error, refused.detail?.reason], ['outlook-send-refused', 'no-send-request'], JSON.stringify(scope));
    driver.partialAfter = 1;
    const first = await invoke('search', { keyword: 'Siguard', range: 'last-365-days' }, scope);
    driver.partialAfter = undefined;
    assert.match(first.continuation, /^c[a-f\d]{12}$/);
    const resumed = await invoke('search', { continuation: first.continuation }, scope);
    assert.deepEqual([resumed.error, resumed.detail], ['outlook-input-invalid', { reason: 'continuation-expired' }], JSON.stringify(scope));
  }
  assert.equal(driver.sentDrafts.length, 0);
  assert.equal((await invoke('send', { draft: draft.id }, {}, '把剛剛的草稿寄出去')).sent, true);
});

test('re-check 3: a negation in the clause of the send verb blocks sending, unless it is the quoted or reply text', async () => {
  const cases: [string, boolean][] = [
    // Negated: none of these is a request to send.
    ['no, send nothing', false],
    ['send this draft later? no', false],
    ['do not, under any circumstances, send this', false],
    ['先別急著寄出', false],
    ['別直接寄這封草稿', false],
    ['請勿直接寄出', false],
    ['不要在沒有經過我再次確認前就寄出', false],
    ['這封草稿別再寄出去了', false],
    ['請勿再寄給 alice@example.org', false],
    ['send it. no', false],
    ['hold off on sending, reply later', false],
    ['wait before you send it', false],
    ['稍後再寄這封草稿', false],
    ['等等再寄', false],
    ['暫時先不要寄出', false],
    ['還沒確認，別寄', false],
    // Positive: explicit requests, and negations that are only the reply's own text.
    ['send it', true],
    ['寄出', true],
    ['幫我寄給 alice@example.org', true],
    ['回覆他說謝謝', true],
    ['回覆這封信說請勿再寄', true],
    ['回覆 Alice 說不用了，謝謝', true],
    ['reply to Alice saying I cannot make it', true],
    ['reply that says "do not send more invoices"', true],
    ['回覆他「別再寄這種信了」', true],
    ['send the draft to no-reply@example.org', true],
    ['reply to no. 3', true],
    ['Not urgent, but send the draft', true],
    ['別忘了寄給 alice@example.org', true],
    ['分別寄給 alice@example.org 和 bob@example.org', true],
  ];
  for (const [text, expected] of cases) assert.equal(sendVerb(text), expected, text);
  // The helper is shared: a new mail and a draft send are refused, a reply is saved as a draft.
  const { driver, mail } = siguardSetup();
  const invoke = (tool: OutlookTool, args: Record<string, unknown>, owner: string) =>
    mail.invoke(tool, args, draftTurn(owner), signal) as Promise<Result>;
  const draft = await invoke('draft', { to: ['Synthetic Recipient <recipient@example.com>'], subject: 'Clause', body: 'x' }, siguardRequest);
  for (const text of ['這封草稿別再寄出去了', 'do not, under any circumstances, send this draft', 'send this draft later? no']) {
    const refused = await invoke('send', { draft: draft.id }, text);
    assert.deepEqual([refused.error, refused.detail?.reason], ['outlook-send-refused', 'no-send-request'], text);
  }
  const fresh = await invoke('send', { to: ['alice@example.org'], subject: 'Hi', body: 'x' }, '請勿再寄給 alice@example.org');
  assert.deepEqual([fresh.error, fresh.detail?.reason], ['outlook-send-refused', 'no-send-request']);
  const rows = (await invoke('search', { keyword: 'Siguard', range: 'last-365-days' }, 'Siguard')).messages;
  const reply = await invoke('send', { replyTo: rows[0].id, body: 'ok' }, `先別急著回覆 ${rows[0].from}`);
  assert.deepEqual([reply.sent, reply.status], [false, 'outlook-send-saved-as-draft']);
  assert.deepEqual([driver.sent.length, driver.sentDrafts.length], [0, 0]);
});

// Third fix round (2026-12-11): the rule became message-level. Any negation, deferral or cancellation word outside the
// reply's own content blocks sending; each "bypass" row below sent before this round.
test('round 3: any negation, deferral or cancellation word outside the reply content blocks a send, a reply and a draft', async () => {
  const cases: [string, boolean][] = [
    // Bypasses: reply content cut short at a boundary, so the later negation counts.
    ['把草稿回覆說好，但不要寄出', false],
    ['回覆說好，但不要寄出給 alice@example.org', false],
    ["reply to Alice saying OK, but don't send it", false],
    ['回覆內容先給我看，不要寄', false],
    ['回信寫完別寄出', false],
    ['請送出內容給我看，不要寄', false],
    ['回覆說好 不要寄', false],
    // Bypasses: a verb only inside quotes is not a send request; a quote before any verb keeps its negation.
    ['Don\'t "send" it', false],
    ['先不要「寄出」', false],
    ['不要「回覆」這封信', false],
    ['請「不要寄出」', false],
    ['"Don\'t" send it', false],
    ['「不要」寄出', false],
    // Bypasses: follow-up refusals.
    ['寄給 alice@example.org？先不要吧', false],
    ['send this draft? not yet', false],
    ['send it? nah', false],
    ["send it? please don't", false],
    ['寄出？不用了', false],
    ['這封寄了嗎？還沒', false],
    ['reply? 先不要', false],
    // Bypasses: words the clause rule did not know.
    ['晚點再寄給 alice@example.org', false],
    ['改天再寄', false],
    ['等我確認再寄', false],
    ['無須寄出', false],
    ['取消寄出', false],
    ['cancel reply to alice@example.org', false],
    ['shouldnt send', false],
    ['neither send nor reply', false],
    // The reviewer's earlier lists.
    ['Please hold—don\'t send', false],
    ['不急，先不用寄', false],
    ['還不要寄', false],
    ['暫時先存草稿就好，別寄', false],
    ['send? nope', false],
    ["nah don't send", false],
    ["never mind, don't send it", false],
    ["先 save draft, don't 寄", false],
    ['我說不要寄出', false],
    // Known over-blocks, refused by design: the owner can rephrase (「寄出」, "send it").
    ['Send it, no delay', false],
    ['寄給陳不凡', false],
    ['send it to alice@example.org, I cannot wait', false],
    ['回覆那封還沒處理的信說收到', false],
    // Positives that must still send.
    ['send it', true],
    ['寄出', true],
    ['確定寄出', true],
    ['幫我寄給 alice@example.org', true],
    ['回覆他說謝謝', true],
    ['回覆這封信說請勿再寄', true],
    ["reply saying we can't attend", true],
    ['Not urgent, but send the draft', true],
    ['別忘了寄給 alice@example.org', true],
    ['回覆 Alice 說不用了，謝謝', true],
    ['回覆他「別再寄這種信了」', true],
    ["回覆他 'ok'", true],
    ['send the draft to no-reply@example.org', true],
    ['reply to no. 3', true],
    ['分別寄給 alice@example.org 和 bob@example.org', true],
  ];
  for (const [text, expected] of cases) assert.equal(sendVerb(text), expected, text);
  // The helper is shared by a draft send, a new mail and a reply, and the refusal says why.
  const { driver, mail } = siguardSetup();
  const invoke = (tool: OutlookTool, args: Record<string, unknown>, owner: string) =>
    mail.invoke(tool, args, draftTurn(owner), signal) as Promise<Result>;
  const draft = await invoke('draft', { to: ['Synthetic Recipient <recipient@example.com>'], subject: 'Round three', body: 'x' }, siguardRequest);
  for (const text of ['把草稿回覆說好，但不要寄出', 'send this draft? not yet', '先不要「寄出」這封草稿', '晚點再寄這封草稿']) {
    const refused = await invoke('send', { draft: draft.id }, text);
    assert.deepEqual([refused.error, refused.detail?.reason, refused.detail?.message], ['outlook-send-refused', 'no-send-request',
      sendRefusals.negated], text);
  }
  for (const text of ['取消寄出給 alice@example.org', '寄給 alice@example.org？先不要吧', 'neither send nor reply to alice@example.org']) {
    const fresh = await invoke('send', { to: ['alice@example.org'], subject: 'Hi', body: 'x' }, text);
    assert.deepEqual([fresh.error, fresh.detail?.reason, fresh.detail?.message], ['outlook-send-refused', 'no-send-request',
      sendRefusals.negated], text);
  }
  const rows = (await invoke('search', { keyword: 'Siguard', range: 'last-365-days' }, 'Siguard')).messages;
  for (const text of [`reply to ${rows[0].from} saying OK, but don't send it`, `回覆 ${rows[0].from}？先不要`, `cancel reply to ${rows[0].from}`]) {
    const reply = await invoke('send', { replyTo: rows[0].id, body: 'ok' }, text);
    assert.deepEqual([reply.sent, reply.status, reply.reason, reply.message], [false, 'outlook-send-saved-as-draft', 'no-reply-request',
      draftReasons['reply-negated']], text);
  }
  assert.deepEqual([driver.sent.length, driver.sentDrafts.length], [0, 0]);
  // Positives go out on each path.
  assert.equal((await invoke('send', { draft: draft.id }, '確定寄出這封草稿')).sent, true);
  assert.equal((await invoke('send', { to: ['alice@example.org'], subject: 'Hi', body: 'x' }, '別忘了寄給 alice@example.org')).sent, true);
  const sent = await invoke('send', { replyTo: rows[0].id, body: 'ok' }, `reply to ${rows[0].from} saying we can't attend`);
  assert.equal(sent.sent, true, JSON.stringify(sent));
});

test('re-check 4: the fake driver compares a resolved address trimmed and lowercased, like outlook-mail.ps1', async () => {
  const { driver, mail } = siguardSetup();
  const invoke = (tool: OutlookTool, args: Record<string, unknown>, owner: string) =>
    mail.invoke(tool, args, draftTurn(owner), signal) as Promise<Result>;
  const draft = await invoke('draft', { to: ['Synthetic Recipient <recipient@example.com>'], subject: 'Spaced', body: 'x' }, siguardRequest);
  driver.mailbox.find(item => item.entryId === 'draft-1')!.to = [{ name: 'Synthetic Recipient', address: ' Recipient@Example.com ' }];
  const sent = await invoke('send', { draft: draft.id }, '把剛剛的草稿寄出去');
  assert.equal(sent.sent, true, JSON.stringify(sent));
  assert.deepEqual(driver.sendDraftExpected, [['recipient@example.com']]);
});
