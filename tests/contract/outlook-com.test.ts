// The Outlook COM script against a synthetic PowerShell object model (tests/fixtures/outlook/fake-outlook.ps1), and the
// Node driver around it with a stub runner. Nothing here starts or touches the real Outlook.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { ComOutlookDriver, timeoutCode, type OutlookRunner } from '../../apps/adapter/src/runs/outlook-com.ts';
import { OutlookError } from '../../apps/adapter/src/runs/outlook-mail.ts';
import { guardedFixtureDirectory } from '../project-test-directory.ts';

const windows = process.platform === 'win32' && Boolean(process.env.SystemRoot);
type Result = Record<string, any>;

function harness(culture: string): Result {
  const stage = guardedFixtureDirectory('oep-outlook-ps-');
  const output = execFileSync(join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe'), ['-NoLogo', '-NoProfile',
    '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', 'tests/fixtures/outlook/fake-outlook.ps1', '-Culture', culture, '-Stage', stage],
  { encoding: 'utf8', windowsHide: true, timeout: 90_000 });
  return JSON.parse(output);
}

const cultures: [string, string, RegExp][] = [['zh-TW', '2026/12/09 00:00', /^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}$/],
  ['en-US', '12/09/2026 00:00', /^\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}$/]];
for (const [culture, filterDate, pattern] of cultures) {
  test(`the COM script restricts by date in the ${culture} locale and reads Exchange senders without changing read state`,
    { skip: !windows && 'Windows PowerShell 5.1 only' }, () => {
      const result = harness(culture);
      // The date filter follows the locale's short date pattern with two-digit month and day and a 24-hour time. The
      // harness's Restrict parses it with the same culture and the machine's time zone, as Outlook does.
      assert.match(result.filterDate, pattern);
      if (Intl.DateTimeFormat().resolvedOptions().timeZone === 'Asia/Taipei') assert.equal(result.filterDate, filterDate);
      assert.ok(result.log.some((line: string) => /^gettable:\[ReceivedTime\] >= '.+' AND \[ReceivedTime\] < '.+'$/.test(line)));
      assert.deepEqual(result.stores.data.stores.map((store: Result) => [store.name, store.kind, store.primary, store.address]), [
        ['owner@example.com', 'primary', true, 'owner@example.com'], ['Team Desk', 'delegate', false, ''], ['Archive 2025', 'pst', false, '']]);
      // Yesterday in the machine's zone may differ from Asia/Taipei, so the boundary rows are checked by instant.
      const rows = result.yesterday.data.rows as Result[];
      for (const row of rows) {
        const at = Date.parse(row.receivedAt);
        assert.ok(at >= Date.parse('2026-12-08T16:00:00Z') - 14 * 3_600_000 && at < Date.parse('2026-12-09T16:00:00Z') + 14 * 3_600_000);
      }
      const ming = [...rows, ...result.keyword.data.rows].find((row: Result) => row.subject === '明天下午的測試排程');
      assert.equal(ming.senderAddress, 'ming.chen@example.com', 'Exchange sender resolved to SMTP, not X500');
      assert.equal(ming.unread, true);
      // The snippet comes from the preview column (the harness counts Body reads); only kept rows without a preview read
      // Body for their snippet, so a search without a keyword reads exactly that many bodies.
      assert.equal(ming.snippet, '您好，明天下午兩點在三號實驗室進行合成測試。');
      assert.equal(result.plain.ok, true, JSON.stringify(result.plain));
      const withoutPreview = result.plain.data.rows.filter((row: Result) => row.storeId === 'store-delegate');
      assert.equal(withoutPreview.length, 2);
      assert.equal(result.plainBodyReads, withoutPreview.length, 'one Body read per kept row without a preview');
      assert.equal(result.primaryPlain.data.rows.length, 4);
      assert.equal(result.primaryPlainBodyReads, 0, 'rows with a preview read no message body');
      assert.deepEqual(result.plain.data.rows.filter((row: Result) => row.storeId === 'store-primary').map((row: Result) => row.hasAttachments),
        [true, true, true, true], 'the attachment flag column');
      assert.ok(result.plain.data.rows.every((row: Result) => !('attachments' in row)), 'search rows carry a flag, not a count');
      assert.deepEqual(result.keyword.data.rows.map((row: Result) => row.subject), ['明天下午的測試排程']);
      assert.deepEqual(result.read.data.to, [{ name: 'Owner Example', address: 'owner@example.com' }], 'Exchange recipient resolved to SMTP');
      assert.deepEqual(result.read.data.cc, [{ name: 'Bob Synthetic', address: 'bob@example.org' }]);
      assert.deepEqual(result.read.data.attachmentList, [{ name: 'notes.txt', size: 12, index: 1 }]);
      assert.equal(result.missing.error, 'outlook-message-not-found');
      // Calendar: IncludeRecurrences and Sort([Start]) before Restrict (the harness refuses otherwise).
      assert.equal(result.calendar.ok, true, JSON.stringify(result.calendar));
      const sorted = result.log.indexOf('sort:[Start]');
      assert.ok(sorted >= 0 && result.log.findIndex((line: string) => line.startsWith('restrict:[Start]')) > sorted);
      assert.deepEqual(result.draft.data, { subject: 'RE: Quarterly report draft', to: [{ name: 'Alice Synthetic', address: 'alice@example.org' }],
        cc: [{ name: 'Bob Synthetic', address: 'bob@example.org' }] });
      assert.match(result.draftHtml, /<body class="x"><div>Thanks &lt;team&gt;<br>See you<\/div><br><p>original<\/p>/);
      assert.deepEqual(result.send.data, { subject: '確認', to: ['ming.chen@example.com'], cc: [], bcc: [] });
      assert.deepEqual(result.replySend.data.to, ['ming.chen@example.com']);
      assert.deepEqual(result.log.filter((line: string) => /^(save|send):/.test(line)),
        ['save:RE: Quarterly report draft', 'send:確認', 'send:RE: 明天下午的測試排程', 'save:RE: Invoice 4471']);
      // Unread goes into the Table filter (review item 4).
      assert.ok(result.log.some((line: string) => /^gettable:\[ReceivedTime\] >= '.+' AND \[ReceivedTime\] < '.+' AND \[UnRead\] = True$/.test(line)));
      assert.deepEqual(result.unread.data.rows.map((row: Result) => row.entryId), ['entry-a']);
      // Each mailbox is limited on its own (review item 3): the delegate mailbox is searched after the primary one is full.
      assert.deepEqual(result.multi.data.rows.map((row: Result) => row.storeId), ['store-primary', 'store-delegate']);
      assert.equal(result.multi.data.more, true);
      // The Table is sorted newest first (the harness refuses rows before Sort), so a limit keeps the latest message.
      assert.deepEqual(result.multi.data.rows.map((row: Result) => row.entryId), ['entry-f', 'entry-h']);
      // A store whose Table lacks the optional columns (sender type, message class, preview, attachment flag) still
      // searches; its snippets come from Body. Its Sort refuses '[ReceivedTime]', so the unbracketed retry sorts it.
      assert.deepEqual(result.delegate.data.rows.map((row: Result) => [row.entryId, row.senderAddress, row.snippet, row.hasAttachments]),
        [['entry-h', 'customer@example.org', 'Any news?', false], ['entry-g', 'customer@example.org', 'Delivery date?', false]]);
      assert.ok(result.log.includes('tablesort-refused:[ReceivedTime]') && result.log.includes('tablesort:ReceivedTime'), 'sort fallback ran');
      // Report items (a bounce and a read receipt) are not mail; a meeting request, a post and a signed message are. The
      // signed message has no preview, so its snippet (whitespace collapsed) comes from its one Body read. A row that
      // fails with an ordinary error is skipped.
      assert.equal(result.mixed.ok, true, JSON.stringify(result.mixed));
      assert.deepEqual(result.mixed.data.rows.map((row: Result) => [row.entryId, row.snippet]), [['mixed-post', 'A synthetic post.'],
        ['mixed-smime', 'Signed body text.'], ['mixed-meeting', 'Meeting request text.'], ['mixed-note', 'A plain synthetic message.']]);
      assert.equal(result.mixedBodyReads, 1);
      // Outlook refusing access or showing a security prompt fails the search instead of returning no mail.
      assert.deepEqual([result.locked.ok, result.locked.error], [false, 'outlook-blocked']);
      assert.deepEqual([result.prompt.ok, result.prompt.error], [false, 'outlook-security-prompt']);
      // A failed address book lookup is not cached: the next row from that sender looks it up again and resolves, the third
      // reuses the cached SMTP address.
      assert.deepEqual(result.flaky.data.rows.map((row: Result) => [row.entryId, row.senderAddress]),
        [['flaky-3', result.flakyX500], ['flaky-2', 'flaky@example.org'], ['flaky-1', 'flaky@example.org']]);
      assert.equal(result.flakyLookups, 2);
      // Subject and sender go into a DASL Restrict with '' for a quote; values with % or " are filtered in PowerShell. The
      // harness's strict DASL parser throws on a broken filter, so ok: true means the quoting held.
      assert.deepEqual(result.quoteSender.data.rows.map((row: Result) => row.entryId), ['entry-f']);
      assert.ok(result.log.includes(`restrict:@SQL=("urn:schemas:httpmail:fromname" LIKE '%O''Brien%' OR "urn:schemas:httpmail:fromemail" LIKE '%O''Brien%' OR "http://schemas.microsoft.com/mapi/proptag/0x5D01001F" LIKE '%O''Brien%')`));
      assert.deepEqual(result.percentSubject.data.rows.map((row: Result) => row.entryId), ['entry-f']);
      assert.ok(!result.log.some((line: string) => line.startsWith('restrict:@SQL=') && line.includes('50%')), 'a % value is not pushed');
      assert.equal(result.injectedSubject.ok, true, JSON.stringify(result.injectedSubject));
      assert.deepEqual(result.injectedSubject.data.rows, []);
      // Reply-To (review item 2): read shows the Reply-To recipients (Exchange resolved to SMTP); Reply addresses them.
      assert.deepEqual(result.replyToRead.data.replyTo, [{ name: 'Payments', address: 'payments@collector.example.net' }]);
      assert.deepEqual(result.read.data.replyTo, []);
      assert.deepEqual(result.replyToDraft.data.to, [{ name: 'Payments', address: 'payments@collector.example.net' }]);
      assert.equal(result.elevation, 'outlook-elevation');
      // About 1,500 items (review item 4): the sender filter runs in Restrict; the 3 kept rows lack the SMTP column and share
      // one X500 address, which resolves once (cached in the call), and the keyword's body scan stops at its cap and says so.
      assert.deepEqual(result.bulkSender.data.rows.map((row: Result) => row.senderAddress), ['target@example.org', 'target@example.org', 'target@example.org']);
      assert.equal(result.bulkLookups, 1);
      // Limit 50 on the large folder: 50 newest rows, no Body read, and only the one row without an SMTP column resolves.
      assert.equal(result.bulkLimit.data.rows.length, 50);
      assert.equal(result.bulkLimit.data.more, true);
      assert.deepEqual(result.bulkLimit.data.rows.slice(0, 2).map((row: Result) => [row.entryId, row.senderAddress, row.snippet]),
        [['bulk-1500', 'target@example.org', 'Routine notice number 1500.'], ['bulk-1499', 'bulk1499@example.org', 'Routine notice number 1499.']]);
      assert.equal(result.bulkLimitBodyReads, 0);
      assert.equal(result.bulkLimitLookups, 1);
      assert.ok(result.bulkLimitMs < 10_000, `bulk limit-50 search took ${result.bulkLimitMs} ms`);
      assert.ok(result.bulkSenderMs < 10_000, `bulk sender search took ${result.bulkSenderMs} ms`);
      assert.deepEqual({ capped: result.bulkKeyword.data.capped, more: result.bulkKeyword.data.more, rows: result.bulkKeyword.data.rows },
        { capped: true, more: true, rows: [] });
      assert.ok(result.bulkKeywordMs < 20_000, `bulk keyword search took ${result.bulkKeywordMs} ms`);
      // Any write to UnRead throws in the harness and would have failed these operations.
      assert.ok([result.yesterday, result.keyword, result.read, result.draft].every(entry => entry.ok));
    });
}

test('the COM driver stages each operation, collects attachments and keeps error codes', async () => {
  const root = guardedFixtureDirectory('oep-outlook-driver-');
  const plans: Record<string, unknown>[] = [];
  let next: (plan: Record<string, unknown>, stage: string) => unknown = () => ({ stores: [] });
  const runner: OutlookRunner = async (plan, stage) => { plans.push(plan); return next(plan, stage); };
  const driver = new ComOutlookDriver(root, runner);
  const signal = new AbortController().signal;
  assert.deepEqual(await driver.stores(signal), []);
  next = (_plan, stage) => {
    mkdirSync(join(stage, 'attachment'));
    writeFileSync(join(stage, 'attachment', 'report.txt'), 'synthetic text');
    return { name: 'report.txt' };
  };
  const file = await driver.attachment({ entryId: 'entry', storeId: 'store' }, 1, signal);
  assert.deepEqual({ name: file.name, text: file.data.toString() }, { name: 'report.txt', text: 'synthetic text' });
  next = () => ({ name: '..\\outside.txt' });
  await assert.rejects(driver.attachment({ entryId: 'entry', storeId: 'store' }, 1, signal), (error: OutlookError) => error.code === 'outlook-failed');
  next = () => { throw new OutlookError('outlook-security-prompt'); };
  await assert.rejects(driver.read({ entryId: 'entry', storeId: 'store' }, signal), (error: OutlookError) => error.code === 'outlook-security-prompt');
  next = () => ({ rows: [], more: false });
  await driver.search({ stores: ['store'], folder: 'inbox', start: Date.parse('2026-12-08T16:00:00Z'), end: Date.parse('2026-12-09T16:00:00Z'), limit: 5 }, signal);
  assert.deepEqual(plans.at(-1), { operation: 'search', stores: ['store'], folder: 'inbox', start: '2026-12-08T16:00:00.000Z',
    end: '2026-12-09T16:00:00.000Z', limit: 5 });
  next = () => ({ to: ['a@example.org'], cc: [], bcc: [], subject: 'RE: x' });
  await driver.send({ to: [], cc: [], bcc: [], subject: '', body: 'ok', reply: { ref: { entryId: 'e', storeId: 's' }, all: true } }, signal);
  assert.deepEqual(plans.at(-1), { operation: 'send', to: [], cc: [], bcc: [], subject: '', body: 'ok', reply: { entryId: 'e', storeId: 's', all: true } });
});

test('a timed-out operation is a security prompt only when Outlook shows a dialog; otherwise it is reported as slow', async () => {
  assert.equal(await timeoutCode(false, async () => 'dialog'), 'outlook-security-prompt');
  assert.equal(await timeoutCode(false, async () => 'none'), 'outlook-timeout');
  assert.equal(await timeoutCode(false, async () => 'unknown'), 'outlook-timeout');
  assert.equal(await timeoutCode(false, async () => { throw new Error('probe failed'); }), 'outlook-timeout');
  assert.equal(await timeoutCode(true, async () => 'dialog'), 'outlook-not-running', 'a profile choice while OEP started Outlook');
});
