// The Outlook COM script against a synthetic PowerShell object model (tests/fixtures/outlook/fake-outlook.ps1), and the
// Node driver around it with a stub runner. Nothing here starts or touches the real Outlook.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { ComOutlookDriver, type OutlookRunner } from '../../apps/adapter/src/runs/outlook-com.ts';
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
      assert.ok(result.log.some((line: string) => /^restrict:\[ReceivedTime\] >= '.+' AND \[ReceivedTime\] < '.+'$/.test(line)));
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
        ['save:RE: Quarterly report draft', 'send:確認', 'send:RE: 明天下午的測試排程']);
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
