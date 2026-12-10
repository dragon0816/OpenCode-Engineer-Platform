// The Outlook COM script against a synthetic PowerShell object model (tests/fixtures/outlook/fake-outlook.ps1), and the
// Node driver around it with a stub runner. Nothing here starts or touches the real Outlook.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { ComOutlookDriver, parseDialogProbe, recoverSearchProgress, timeoutCode, type OutlookRunner } from '../../apps/adapter/src/runs/outlook-com.ts';
import { siguardMessages } from '../fixtures/outlook/fake-driver.ts';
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
        ['save:RE: Quarterly report draft', 'send:確認', 'send:RE: 明天下午的測試排程', 'save:RE: Invoice 4471',
          // The new drafts are saved, and only the explicit send-draft operation sends one.
          'save:Siguard mail threads', 'save:Embedded', 'send:Siguard mail threads',
          // Review fixes: the unresolved draft is refused (never sent); the odd display name is saved.
          'save:Odd name']);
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
      // The Bulk folder refuses keyword filters, so its keyword search scans; the cap now ends the call with a continuation.
      assert.deepEqual(result.bulkKeyword.data.modes, ['scan']);
      assert.equal(result.bulkKeyword.data.partial, true);
      assert.ok(result.bulkKeyword.data.cursor?.before, 'a cursor after the last row read');
      assert.ok(result.bulkKeywordMs < 20_000, `bulk keyword search took ${result.bulkKeywordMs} ms`);
      // Keyword modes (field report TP401555): the content index on an indexed store reads no message body; without the
      // index the store's LIKE does the same; a CJK keyword uses LIKE (the index matches words, not substrings). The keyword
      // also matches the sender's address and the To and Cc names. Drafts are found by their last change time.
      const siguardHits = siguardMessages.filter(message => message.hit).map(message => message.id).sort();
      for (const name of ['siguardIndex', 'siguardLike']) {
        assert.equal(result[name].ok, true, JSON.stringify(result[name]));
        assert.deepEqual(result[name].data.rows.map((row: Result) => row.entryId).sort(), siguardHits, name);
        assert.equal(result[name + 'BodyReads'], 0, name + ' opens no message for its body');
        assert.equal(result[name].data.partial, undefined);
      }
      assert.deepEqual(result.siguardIndex.data.modes, ['index', 'index', 'index', 'index']);
      assert.deepEqual(result.siguardLike.data.modes, ['like', 'like', 'like', 'like']);
      assert.ok(result.log.some((line: string) => line.includes('"urn:schemas:httpmail:textdescription" ci_startswith \'Siguard\'')));
      assert.ok(result.log.some((line: string) => line.includes('"urn:schemas:httpmail:displaycc" LIKE \'%Siguard%\'')));
      assert.deepEqual(result.siguardCjk.data.modes, ['like', 'like', 'like', 'like']);
      assert.deepEqual(result.siguardCjk.data.rows.map((row: Result) => row.entryId).sort(), ['siguard-13', 'siguard-14', 'siguard-15']);
      assert.equal(result.siguardCjkBodyReads, 0);
      // Thread searches carry the conversation id (hex from the binary column), the To and Cc names and the folder.
      const byId = new Map((result.siguardIndex.data.rows as Result[]).map(row => [row.entryId, row]));
      assert.equal(byId.get('siguard-01')!.conversationId, 'A1A1A1A1A1A1A1A1A1A1A1A1A1A1A1A1');
      assert.equal(byId.get('siguard-08')!.conversationId, '');
      assert.equal(byId.get('siguard-10')!.displayTo, 'Siguard Team');
      assert.equal(byId.get('siguard-10')!.folder, 'Drafts');
      assert.equal(byId.get('siguard-10')!.receivedAt, '2026-11-11T02:00:00.000Z', 'a draft is dated by its last change');
      assert.equal(byId.get('siguard-13')!.displayCc, 'Siguard PM');
      assert.ok(result.log.includes('tablesort:[LastModificationTime]'));
      // The resumable body scan: at most 300 bodies per call, each call returns what it found with a cursor, and the next
      // call starts after the last row read, so nothing is read twice and nothing is missed.
      const calls = result.scanCalls as Result[];
      assert.deepEqual(calls.map(call => [call.ok, call.partial, call.rows]), [[true, true, []], [true, true, ['bulk-1150']],
        [true, false, ['bulk-900']]]);
      assert.deepEqual(calls.map(call => call.bodyReads), [300, 300, calls[2].bodyReads]);
      assert.ok(calls[2].bodyReads > 0 && calls[2].bodyReads < 300);
      assert.ok(calls.every(call => JSON.stringify(call.modes) === '["scan"]'));
      assert.deepEqual([calls[0].cursor.before, calls[0].cursor.seen], ['2026-12-09T00:20:01.000Z', ['bulk-1201']]);
      // A time slice that has passed stops before the first folder with no rows: partial, never an error.
      assert.equal(result.budgetStop.ok, true);
      assert.deepEqual([result.budgetStop.data.partial, result.budgetStop.data.rows, result.budgetStop.data.cursor],
        [true, [], { store: 0, folder: 0, before: null, seen: [], kept: 0 }]);
      // A new draft: To with a display name, six messages attached (five as .msg files, siguard-12 embedded because SaveAs
      // failed), saved in Drafts, read back, never sent, and its .msg folder removed. Only send-draft sends it; a message
      // that was already sent is refused.
      assert.equal(result.newDraft.ok, true, JSON.stringify(result.newDraft));
      assert.deepEqual(result.newDraft.data.to, [{ name: 'Synthetic Recipient', address: 'recipient@example.com' }]);
      assert.equal(result.newDraft.data.attachments.length, 6);
      assert.equal(result.newDraft.data.storeId, 'store-primary');
      assert.equal(result.log.filter((line: string) => line.startsWith('attach-file:')).length, 5);
      assert.deepEqual(result.log.filter((line: string) => line.startsWith('attach-item:')),
        ['attach-item:_EXT_ RE_ Lab booking for Siguard.msg', 'attach-item:_EXT_ RE_ Lab booking for Siguard.msg']);
      assert.equal(result.newDraftFolderLeft, false, 'the .msg files are deleted');
      assert.equal(result.newDraftSent, false);
      assert.equal(result.embeddedOnly.ok, true);
      assert.deepEqual(result.sendDraft.data, { subject: 'Siguard mail threads', to: ['recipient@example.com'], cc: [], bcc: [] });
      assert.equal(result.sendSentItem.error, 'outlook-input-invalid');
      // Review fix 1: after ResolveAll the recipients are read again; a name the address book resolved to an address OEP
      // did not check, or a send without the checked list, is refused and nothing is sent.
      assert.deepEqual([result.sendUnresolved.ok, result.sendUnresolved.error], [false, 'outlook-send-refused']);
      assert.deepEqual([result.sendWithoutExpected.ok, result.sendWithoutExpected.error], [false, 'outlook-send-refused']);
      assert.equal(result.unresolvedSent, false);
      // A recipient list that fails to load is reported, not silently shortened.
      assert.equal(result.readBroken.ok, true, JSON.stringify(result.readBroken));
      assert.deepEqual([result.readBroken.data.recipientsIncomplete, result.readBroken.data.to], [true, []]);
      assert.equal(result.read.data.recipientsIncomplete, false);
      // Review fix 5: the display name loses its semicolon, backslash and tab, so it cannot add a recipient.
      assert.deepEqual(result.oddName.data.to, [{ name: 'Evil xyz', address: 'recipient@example.com' }]);
      // Review fix 7a: a localized default Drafts folder is dated by the last change, like 'drafts'.
      assert.equal(result.localizedDrafts.ok, true, JSON.stringify(result.localizedDrafts));
      assert.deepEqual(result.localizedDrafts.data.rows.map((row: Result) => row.entryId).sort(), [...result.localizedDraftIds].sort());
      assert.ok(result.localizedDraftIds.length > 0);
      // Review fix 7b: the per-mailbox row limit carries over the continuation (limit 1: bulk-900 is not a second row).
      const limited = result.limitedCalls as Result[];
      assert.deepEqual(limited.map(call => [call.ok, call.rows, call.partial]), [[true, [], true], [true, ['bulk-1150'], true], [true, [], false]]);
      assert.equal(limited[1].cursor.kept, 1);
      assert.equal(limited[2].more, true);
      // Re-check fix 1: a continuation that starts with kept = 1 and an empty row list, whose first row is filtered out,
      // still finishes and keeps the next match (limit 2: bulk-1150, the second row of this mailbox).
      assert.deepEqual([result.resumed.ok, result.resumed.error, result.resumed.rows, result.resumed.partial],
        [true, null, ['bulk-1150'], true], JSON.stringify(result.resumed));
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
  // A search carries its time slice: it stops on its own before the technical timeout and returns a continuation.
  assert.deepEqual(plans.at(-1), { operation: 'search', stores: ['store'], folder: 'inbox', start: '2026-12-08T16:00:00.000Z',
    end: '2026-12-09T16:00:00.000Z', limit: 5, budgetMs: 30_000 });
  next = () => ({ rows: [], more: false, partial: true, cursor: { store: 0, folder: 1, before: '2026-12-09T00:00:00.000Z', seen: ['x'] },
    modes: ['like'] });
  assert.deepEqual(await driver.search({ stores: ['store'], folder: 'inbox', start: 0, end: 1, limit: 5 }, signal),
    { rows: [], more: false, partial: true, cursor: { store: 0, folder: 1, before: '2026-12-09T00:00:00.000Z', seen: ['x'] }, modes: ['like'] });
  next = () => ({ entryId: 'draft-1', storeId: 'store', to: [{ name: 'R', address: 'r@example.com' }], cc: [], bcc: [], subject: 's',
    attachments: ['a.msg', 'b.msg'] });
  assert.deepEqual(await driver.draft({ to: [{ name: 'R', address: 'r@example.com' }], cc: [], bcc: [], subject: 's', body: 'b', html: false,
    messages: [{ entryId: 'e', storeId: 'store' }] }, signal), { ref: { entryId: 'draft-1', storeId: 'store' },
    to: [{ name: 'R', address: 'r@example.com' }], cc: [], bcc: [], subject: 's', attachments: ['a.msg', 'b.msg'] });
  assert.equal(plans.at(-1)!.operation, 'draft');
  // Sending a draft carries the addresses OEP checked; the script refuses any other after ResolveAll.
  next = () => ({ to: ['r@example.com'], cc: [], bcc: [], subject: 's' });
  await driver.sendDraft({ entryId: 'draft-1', storeId: 'store' }, ['r@example.com'], signal);
  assert.deepEqual(plans.at(-1), { operation: 'send-draft', entryId: 'draft-1', storeId: 'store', expected: ['r@example.com'] });
  next = () => ({ to: ['a@example.org'], cc: [], bcc: [], subject: 'RE: x' });
  await driver.send({ to: [], cc: [], bcc: [], subject: '', body: 'ok', reply: { ref: { entryId: 'e', storeId: 's' }, all: true } }, signal);
  assert.deepEqual(plans.at(-1), { operation: 'send', to: [], cc: [], bcc: [], subject: '', body: 'ok', reply: { entryId: 'e', storeId: 's', all: true } });
});

test('a search that the technical timeout stopped returns its progress with a continuation instead of an error', () => {
  const stage = guardedFixtureDirectory('oep-outlook-progress-');
  const plan = { operation: 'search', stores: ['s1', 's2'], folders: ['inbox', 'sent'] };
  assert.equal(recoverSearchProgress(stage, plan), undefined, 'no progress file: the timeout error stands');
  const row = { entryId: 'e1', storeId: 's1', subject: 'Synthetic' };
  // Stopped inside a folder: the continuation resumes after the last row read.
  writeFileSync(join(stage, 'progress.json'), JSON.stringify({ rows: [row], more: false, modes: ['scan'],
    cursor: { store: 0, folder: 1, before: '2026-11-01T00:00:00.000Z', seen: ['e1'] } }));
  assert.deepEqual(recoverSearchProgress(stage, plan), { rows: [row], more: false, modes: ['scan'], partial: true, timedOut: true,
    cursor: { store: 0, folder: 1, before: '2026-11-01T00:00:00.000Z', seen: ['e1'] } });
  // Stopped at a folder's first step (a hung Restrict): that folder is skipped and named, the next one continues.
  writeFileSync(join(stage, 'progress.json'), JSON.stringify({ rows: [row], more: false, cursor: { store: 0, folder: 1, before: null, seen: [] } }));
  assert.deepEqual(recoverSearchProgress(stage, plan), { rows: [row], more: false, partial: true, timedOut: true,
    cursor: { store: 1, folder: 0, before: null, seen: [], kept: 0 }, skipped: [{ store: 0, folder: 1 }] });
  // The next folder of the same mailbox keeps that mailbox's kept-row count, so a continuation does not reset its cap.
  writeFileSync(join(stage, 'progress.json'), JSON.stringify({ rows: [row], more: false, cursor: { store: 0, folder: 0, before: null, seen: [], kept: 7 } }));
  assert.deepEqual(recoverSearchProgress(stage, plan)?.cursor, { store: 0, folder: 1, before: null, seen: [], kept: 7 });
  // The last folder of the last mailbox: nothing left to continue.
  writeFileSync(join(stage, 'progress.json'), JSON.stringify({ rows: [], more: false, cursor: { store: 1, folder: 1, before: null, seen: [] } }));
  assert.deepEqual(recoverSearchProgress(stage, plan), { rows: [], more: false, timedOut: true, skipped: [{ store: 1, folder: 1 }] });
  writeFileSync(join(stage, 'progress.json'), '{"rows": [');
  assert.equal(recoverSearchProgress(stage, plan), undefined, 'an unreadable progress file');
});

test('a timed-out operation is a security prompt only for the Object Model Guard prompt; other dialogs mean a busy Outlook', async () => {
  assert.equal(await timeoutCode(false, async () => 'security-prompt'), 'outlook-security-prompt');
  // Field report (TP401555, 1.0.58): the Reminders window or Send/Receive progress is a dialog too, but not a prompt.
  assert.equal(await timeoutCode(false, async () => 'other-dialog'), 'outlook-timeout');
  assert.equal(await timeoutCode(false, async () => 'none'), 'outlook-timeout');
  assert.equal(await timeoutCode(false, async () => 'unknown'), 'outlook-timeout');
  assert.equal(await timeoutCode(false, async () => { throw new Error('probe failed'); }), 'outlook-timeout');
  assert.equal(await timeoutCode(true, async () => 'security-prompt'), 'outlook-not-running', 'a profile choice while OEP started Outlook');
  assert.equal(await timeoutCode(true, async () => 'other-dialog'), 'outlook-not-running');
  // The probe prints only a classification; the old bare 'dialog' answer and any other text count as unknown.
  for (const [output, kind] of [['security-prompt\r\n', 'security-prompt'], ['other-dialog', 'other-dialog'], ['none', 'none'],
    ['dialog', 'unknown'], ['', 'unknown'], ['A program is trying to access', 'unknown']] as const) {
    assert.equal(parseDialogProbe(output), kind, output);
  }
});

test('the dialog probe tells the guard prompt (English and zh-TW) from Reminders and Send/Receive windows', { skip: !windows && 'Windows PowerShell 5.1 only' }, () => {
  // Synthetic window texts as UI Automation reads them: title, static texts, check boxes and buttons, with the counts of
  // check boxes and combo boxes. The probe prints only the class; Get-OutlookDialogKind is its classifier.
  const dialogs: Record<string, { texts: string[]; checks: number; combos: number; expected: string }> = {
    guardEnglish: { checks: 1, combos: 1, expected: 'security-prompt', texts: ['Microsoft Outlook',
      'A program is trying to access e-mail address information stored in Outlook. If this is unexpected, click Deny and verify your antivirus software is up-to-date.',
      'Allow access for', 'Allow', 'Deny', 'Help'] },
    guardSend: { checks: 0, combos: 0, expected: 'security-prompt', texts: ['Microsoft Outlook',
      'A program is trying to send an e-mail message on your behalf. If this is unexpected, click Deny.', 'Allow', 'Deny'] },
    guardZhTw: { checks: 1, combos: 1, expected: 'security-prompt', texts: ['Microsoft Outlook',
      '有程式正嘗試存取您儲存在 Outlook 中的電子郵件地址資訊。如果這是非預期的，請按 [拒絕]，並確認您的防毒軟體已更新。',
      '允許存取的時間(A)', '允許(A)', '拒絕(D)', '說明(H)'] },
    guardZhTwVariant: { checks: 0, combos: 0, expected: 'security-prompt', texts: ['Microsoft Outlook',
      '有一個程式正在嘗試代表您傳送電子郵件訊息。', '允許', '拒絕'] },
    guardLayoutOnly: { checks: 1, combos: 1, expected: 'security-prompt', texts: ['Microsoft Outlook', '允許存取的時間(A)', '允許(A)', '拒絕(D)'] },
    remindersZhTw: { checks: 0, combos: 1, expected: 'other-dialog', texts: ['1 個提醒', '專案週會', '開始時間: 2026年12月10日 上午 09:00',
      '全部關閉(A)', '開啟項目(O)', '關閉(D)', '按一下 [延後] 會在下列時間再次提醒您:', '延後(S)'] },
    remindersEnglish: { checks: 0, combos: 1, expected: 'other-dialog', texts: ['2 Reminders', 'Synthetic weekly sync',
      'Start time: Thursday, December 10, 2026 9:00 AM', 'Dismiss All', 'Open Item', 'Dismiss', 'Click Snooze to be reminded again in:', 'Snooze'] },
    sendReceiveZhTw: { checks: 1, combos: 0, expected: 'other-dialog', texts: ['Outlook 傳送/接收進度', '工作', '錯誤', '取消全部(C)',
      '在傳送/接收時不要顯示此對話方塊(D)'] },
    sendReceiveEnglish: { checks: 1, combos: 0, expected: 'other-dialog', texts: ['Outlook Send/Receive Progress', 'Tasks', 'Errors',
      'Cancel All', "Don't show this dialog box during Send/Receive"] },
    // A message's subject inside another window does not make it a prompt unless it has the prompt's layout.
    mailAboutAllowDeny: { checks: 0, combos: 0, expected: 'other-dialog', texts: ['Outlook', 'Allow or deny the request?'] },
    // Review fix 6: the wording split over two controls (joined with a line break) still matches.
    guardZhTwSplit: { checks: 0, combos: 0, expected: 'security-prompt', texts: ['Microsoft Outlook', '有程式正嘗試',
      '存取您儲存在 Outlook 中的電子郵件地址資訊。'] },
    guardZhCnSplit: { checks: 0, combos: 0, expected: 'security-prompt', texts: ['Microsoft Outlook', '有程序正在尝试',
      '访问您存储在 Outlook 中的电子邮件地址信息。'] },
  };
  const stage = guardedFixtureDirectory('oep-outlook-probe-');
  const input = join(stage, 'dialogs.json');
  writeFileSync(input, JSON.stringify(dialogs), 'utf8');
  const script = [
    "$ErrorActionPreference = 'Stop'",
    ". ./scripts/windows/outlook-dialog-probe.ps1 -Mode library",
    `$dialogs = [IO.File]::ReadAllText('${input.replaceAll("'", "''")}', [Text.Encoding]::UTF8) | ConvertFrom-Json`,
    '$out = [ordered]@{}',
    'foreach ($p in $dialogs.PSObject.Properties) { $out[$p.Name] = Get-OutlookDialogKind @($p.Value.texts) ([int]$p.Value.checks) ([int]$p.Value.combos) }',
    'ConvertTo-Json -InputObject $out -Compress',
  ].join('; ');
  const output = execFileSync(join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe'), ['-NoLogo', '-NoProfile',
    '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { encoding: 'utf8', windowsHide: true, timeout: 60_000 });
  const kinds = JSON.parse(output) as Record<string, string>;
  for (const [name, dialog] of Object.entries(dialogs)) assert.equal(kinds[name], dialog.expected, name);
  // The probe script stays ASCII (Windows PowerShell 5.1 reads it in the ANSI code page) and prints no window text.
  const source = readFileSync('scripts/windows/outlook-dialog-probe.ps1', 'utf8');
  assert.ok(![...source].some(character => character.charCodeAt(0) > 127), 'ASCII only');
  assert.doesNotMatch(source, /Write-(?:Host|Output)\s+\$(?:texts|all|window)/i);
});
