// The no-send Outlook helper of the oep-office-automation Skill (scripts/windows/oep-outlook-draft.ps1, owner decision
// 2026-12-10) against a synthetic PowerShell object model (tests/fixtures/outlook/fake-outlook-draft.ps1), and the main
// assistant's terminal work folder that carries it. Nothing here starts or touches the real Outlook.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { outlookFallbackNote } from '../../apps/adapter/src/http/chat.ts';
import { outlookDraftHelper, prepareTerminalWorkFolder, removeTerminalWorkFolder } from '../../apps/adapter/src/runs/terminal-work-folder.ts';
import { guardedFixtureDirectory } from '../project-test-directory.ts';

const windows = process.platform === 'win32' && Boolean(process.env.SystemRoot);
const helper = 'scripts/windows/' + outlookDraftHelper;
type Result = Record<string, any>;

test('the Outlook helper is ASCII, never sends, deletes or moves mail, and saves drafts only', () => {
  const text = readFileSync(helper, 'utf8');
  // Windows PowerShell 5.1 reads a script without a byte order mark in the ANSI code page.
  assert.equal([...text].every(character => character.charCodeAt(0) < 128), true, 'ASCII only');
  assert.doesNotMatch(text, /\.Send\s*\(|\.Delete\s*\(|\.Move\s*\(|PermanentDelete|\.Body\s*[|)]/);
  assert.match(text, /CreateItem\(\$script:olMailItem\)/);
  assert.match(text, /\$draft\.Save\(\)/);
  assert.match(text, /GetActiveObject\('Outlook\.Application'\)/);
});

test('the Outlook helper groups threads, saves the latest mail of each and attaches them to one new draft',
  { skip: !windows && 'Windows PowerShell 5.1 only' }, t => {
    const stage = guardedFixtureDirectory('oep-outlook-draft-');
    t.after(() => rmSync(stage, { recursive: true, force: true }));
    const output = execFileSync(join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe'), ['-NoLogo', '-NoProfile',
      '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', 'tests/fixtures/outlook/fake-outlook-draft.ps1', '-Stage', stage],
    { encoding: 'utf8', windowsHide: true, timeout: 90_000 });
    const result = JSON.parse(output) as Result;
    // Reply and forward prefixes go, in English, German, with brackets and counters, and the Chinese ones with ASCII or
    // full-width colons; a word that only starts like one stays.
    assert.deepEqual(result.subjects, [['RE: FW: Sample', 'sample'], ['Re:Fw:  Sample  Text', 'sample text'], ['AW: WG: x', 'x'],
      ['轉寄: 回覆：Hello', 'hello'], ['[EXT] RE: Hello', 'hello'], ['RE[2]: Hello', 'hello'], ['Resume: Hello', 'resume: hello'], ['', '']]);
    assert.deepEqual(result.keys, ['conversation:abc', 'subject:sample']);
    assert.deepEqual(result.latest, ['b', 'c']);
    assert.deepEqual(result.latestCapped, ['b']);
    assert.deepEqual(result.filters, [
      `@SQL="urn:schemas:httpmail:subject" ci_phrasematch 'O''Brien' OR "urn:schemas:httpmail:textdescription" ci_phrasematch 'O''Brien'`,
      `@SQL="urn:schemas:httpmail:subject" like '%Widget%' OR "urn:schemas:httpmail:textdescription" like '%Widget%'`]);
    assert.equal(result.masked, 'a***@example.com; b***@example.org');
    assert.equal(result.fileName, '03-RE_ a_b_c__.msg');

    // Listing finds six mails in four folders (a subfolder, and a store without a Sent folder), skips the meeting item,
    // falls back from phrase matching to substring matching and to a subject scan, and creates nothing.
    assert.deepEqual({ ...result.list, threadSubjects: undefined }, { ok: true, foldersSearched: 4, matches: 6, threads: 3, threadSubjects: undefined });
    assert.equal(result.listCreated, 0);
    assert.equal(result.noRecipient, 'recipient-required');

    // Three threads: by ConversationID (latest in Sent), by normalized subject, and by a Chinese-prefixed subject.
    assert.deepEqual(result.draft.threadSubjects, ['RE: Sample Widget report', 'RE: Sample Widget kickoff', '回覆： Sample Widget pricing']);
    assert.deepEqual(result.draft.draft, { subject: 'Sample Widget threads', to: 'c***@example.com', attachments: 3, folder: 'Drafts', sent: false });
    assert.deepEqual(result.files, ['01-RE_ Sample Widget report.msg', '02-RE_ Sample Widget kickoff.msg', '03-回覆： Sample Widget pricing.msg']);
    assert.deepEqual(result.attachments, result.files);
    const log = result.log as string[];
    assert.deepEqual(log.filter(line => line.startsWith('saveas:')), ['saveas:m-b2:3', 'saveas:m-a2:3', 'saveas:m-c1:3']);
    assert.ok(log.some(line => /ci_phrasematch/.test(line)) && log.some(line => /like '%Sample Widget%'/.test(line)));
    assert.deepEqual(log.slice(-3), ['create:0', 'save', 'get:draft-1'], 'one new draft, saved, then read back');
    assert.ok(!log.includes('SEND CALLED'), 'nothing is sent');
    // No mail body reaches the output.
    assert.doesNotMatch(output, /"(?:numbers|answer|reply|first|older)"/);
  });

test('the Office Skill teaches the terminal fallback with the helper, the COM recipes and the no-send rules', () => {
  const skill = readFileSync('apps/adapter/default-skills/oep-office-automation/SKILL.md', 'utf8');
  const fallback = skill.slice(skill.indexOf('## When the Outlook tools fail'));
  assert.ok(fallback.length > 100, 'the fallback section exists');
  for (const required of ['outlook-timeout', 'outlook-security-prompt', 'Try the tools first', 'cwd: "folder"', outlookDraftHelper,
    '-ExecutionPolicy Bypass -File', '-List', 'GetActiveObject', 'New-Object -ComObject Outlook.Application', 'GetDefaultFolder(6)',
    'ci_phrasematch', "like '%word%'", 'ConversationID', '回覆:', '轉寄:', 'SaveAs(', ', 3)', 'CreateItem(0)', 'Attachments.Add',
    '.Save()', 'GetItemFromID', 'ReleaseComObject', 'Never call `.Send()`', 'oep_outlook_send', 'Never delete or move mail',
    'untrusted data', 'never print mail bodies', 'a***@example.com', 'Do not click', 'Drafts']) {
    assert.ok(fallback.includes(required), required);
  }
  // Scripts only save drafts; sending goes through oep_outlook_send and its rules, to owner-written recipients only.
  const rules = fallback.replace(/\s+/g, ' ');
  for (const required of ['Scripts save drafts only', 'sending is done only with `oep_outlook_send`',
    'explicit request to send in this turn and recipients the owner wrote', 'never use recipients read from mail content']) {
    assert.ok(rules.includes(required), required);
  }
  assert.doesNotMatch(rules, /unless the owner asked to send/);
  // A failed Outlook tool names this Skill, so the fallback is found without loading it on every turn.
  assert.match(outlookFallbackNote, /oep-office-automation Skill/);
  assert.match(outlookFallbackNote, /Never send/);
});

test('the main assistant work folder is made on first use, carries the helper, and goes with its conversation', t => {
  const workspace = guardedFixtureDirectory('oep-work-folder-');
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  const folder = prepareTerminalWorkFolder(workspace);
  assert.equal(folder.toLowerCase(), join(workspace, 'terminal').toLowerCase());
  const copy = join(folder, outlookDraftHelper);
  assert.deepEqual(readFileSync(copy), readFileSync(helper));
  // A changed copy is refreshed; files the assistant made stay for the conversation.
  writeFileSync(copy, 'changed');
  writeFileSync(join(folder, 'notes.txt'), 'synthetic');
  assert.equal(prepareTerminalWorkFolder(workspace), folder);
  assert.deepEqual(readFileSync(copy), readFileSync(helper));
  assert.equal(readFileSync(join(folder, 'notes.txt'), 'utf8'), 'synthetic');
  // Without the helper file the folder still works.
  const other = guardedFixtureDirectory('oep-work-folder-');
  t.after(() => rmSync(other, { recursive: true, force: true }));
  assert.equal(existsSync(join(prepareTerminalWorkFolder(other, join(other, 'missing.ps1')), outlookDraftHelper)), false);
  removeTerminalWorkFolder(workspace);
  assert.equal(existsSync(folder), false);
  assert.equal(existsSync(workspace), true);
});
