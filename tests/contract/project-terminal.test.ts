import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { ServerResponse } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { endJobProcesses, ProjectWriterJobs } from '../../apps/adapter/src/runs/project-writer-jobs.ts';
import { ProjectLocks } from '../../apps/adapter/src/runs/turn-routing.ts';
import { discoverTerminalShells, emulatorReplies, ProjectTerminals } from '../../apps/adapter/src/http/project-terminal.ts';
import { allowedModelTool, brokerToolNames, sessionPermissions } from '../../apps/adapter/src/opencode/permissions.ts';
import { terminalTool } from '../../apps/adapter/src/opencode/terminal-tools.ts';
import { runTerminalFolder, terminalFolderEnvironment, terminalStoppedNote } from '../../apps/adapter/src/runs/terminal-folder.ts';
import { jobHelper } from '../../apps/adapter/src/runs/windows-job-helper.ts';

// The request that opens a terminal waits for the Job helper program before it calls `open`; so do these tests.
await jobHelper();

const { commandIssue, commandShell, supportsCommandPaste } = await import(new URL('../../apps/web/src/shell-command.js', import.meta.url).href) as {
  commandIssue: (text: string) => string | undefined;
  commandShell: (language: string) => string | undefined;
  supportsCommandPaste: (shell: string, text: string) => boolean;
};

test('assistant command fences map to the owner terminal shells', () => {
  for (const [shell, languages] of Object.entries({
    powershell: ['powershell', 'PowerShell', 'pwsh', 'ps1', 'shell', 'console'],
    cmd: ['cmd', 'bat'], 'git-bash': ['bash', 'sh'],
  })) {
    for (const language of languages) assert.equal(commandShell(language), shell, language);
  }
  for (const language of ['', 'python', 'zsh', 'shell-session', '__proto__']) {
    assert.equal(commandShell(language), undefined, language);
  }
});

test('assistant command integrity permits ordinary text and rejects all invisible character classes', () => {
  assert.equal(commandIssue("Write-Output 文字\r\n\tWrite-Output '🙂'\nWrite-Output done"), undefined);
  const controls = Array.from({ length: 160 }, (_, code) => code)
    .filter(code => (code < 32 || code >= 127) && ![9, 10, 13].includes(code));
  const format = [0x00ad, 0x061c, 0x200b, 0x200c, 0x200d, 0x200e, 0x200f,
    0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2060, 0x2066, 0x2067, 0x2068, 0x2069, 0xfeff];
  const defaultIgnorable = [0x034f, 0x115f, 0x17b4, 0xfe0f, 0xe0100];
  for (const code of [...controls, ...format, ...defaultIgnorable, 0xd800]) {
    assert.equal(commandIssue('echo ' + String.fromCodePoint(code) + 'text'), 'invisible', code.toString(16));
  }
});

test('assistant command size limit counts UTF-8 bytes', () => {
  assert.equal(commandIssue('a'.repeat(8192)), undefined);
  assert.equal(commandIssue('a'.repeat(8193)), 'too-large');
  assert.equal(commandIssue('🙂'.repeat(2048)), undefined);
  assert.equal(commandIssue('🙂'.repeat(2048) + 'a'), 'too-large');
});

test('shells offer Copy when their editors cannot preserve the displayed block in one paste', () => {
  assert.equal(supportsCommandPaste('cmd', 'echo ready'), true);
  for (const separator of ['\r', '\n', '\r\n', '\t']) {
    const text = `echo one${separator}echo two`;
    assert.equal(supportsCommandPaste('cmd', text), false);
    assert.equal(supportsCommandPaste('powershell', text), true);
    assert.equal(supportsCommandPaste('git-bash', text), !separator.includes('\r'));
  }
});

test('terminal discovers only standard PowerShell, Command Prompt and Git for Windows locations', () => {
  const env = { SystemRoot: 'C:\\Windows', ProgramFiles: 'C:\\Program Files', LOCALAPPDATA: 'C:\\Users\\synthetic\\AppData\\Local',
    PATH: 'C:\\unreviewed', SHELL: 'C:\\unreviewed\\bash.exe' };
  const legacy = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
  const cmd = 'C:\\Windows\\System32\\cmd.exe';
  const pwsh = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe';
  const git = 'C:\\Users\\synthetic\\AppData\\Local\\Programs\\Git\\bin\\bash.exe';
  const files = new Set([legacy, cmd, 'C:\\unreviewed\\bash.exe']);
  assert.deepEqual([...discoverTerminalShells(env, path => files.has(path))], [['powershell', legacy], ['cmd', cmd]]);
  files.add(pwsh).add(git);
  assert.deepEqual([...discoverTerminalShells(env, path => files.has(path))], [['powershell', pwsh], ['cmd', cmd], ['git-bash', git]]);
  assert.deepEqual([...discoverTerminalShells(env, () => false)], []);
});

test('the agent broker and every origin lack an owner terminal tool', () => {
  assert.deepEqual(brokerToolNames.filter(name => /terminal|shell|bash/.test(name)), [terminalTool]);
  for (const origin of ['web', 'channel', 'delegation', 'schedule'] as const) {
    const rules = sessionPermissions({ agentID: 'synthetic', origin, status: true, builder: true, python: true });
    const isolated = sessionPermissions({ agentID: 'synthetic', origin, status: true, builder: true, python: true, terminal: true });
    for (const tool of ['terminal', 'bash', 'oep_terminal', 'oep_terminal_input', 'oep_terminal_output']) {
      assert.equal(allowedModelTool(rules, tool), false, origin + '/' + tool);
      // The owner's Telegram turns hold the agent terminal too (owner decision 2026-12-10); no origin gets any other.
      assert.equal(allowedModelTool(isolated, tool), (origin === 'web' || origin === 'channel') && tool === terminalTool, origin + '/' + tool);
    }
  }
});


test('answers the terminal emulator sends by itself are told from the owner’s input', () => {
  // Cursor position, device attributes, status, focus and colour reports. Opening a tab sends some of them, and they
  // must not make the terminal the folder's writer.
  for (const reply of ['\x1b[1;1R', '\x1b[?1;2c', '\x1b[>0;276;0c', '\x1b[0n', '\x1b[I', '\x1b[O',
    '\x1b]11;rgb:0000/0000/0000\x1b\\', '\x1b]10;rgb:ffff/ffff/ffff\x07', '\x1b[24;80R\x1b[?1;2c']) {
    assert.equal(emulatorReplies.test(reply), true, JSON.stringify(reply));
  }
  for (const typed of ['a', '\r', '\x03', '\x1b[A', '\x1b', '\x1b[1;1Rdir\r', 'dir\r\x1b[1;1R', '']) {
    assert.equal(emulatorReplies.test(typed), false, JSON.stringify(typed));
  }
});

test('on a host without Jobs a terminal waits for the folder, holds it for its session and can be closed before launch', {
  skip: process.platform !== 'win32',
}, async t => {
  const directory = mkdtempSync(join(process.env.OEP_DATA_DIR!, 'terminal-lock-'));
  const terminals = new ProjectTerminals(directory);
  t.after(async () => { await terminals.close(); rmSync(directory, { recursive: true, force: true }); });
  const locks = new ProjectLocks();
  const signal = new AbortController().signal;
  await locks.acquire('physical-folder', 'apply', signal);
  let launched = false;
  // Without a Job nothing can be observed, so the terminal takes the folder before its shell starts.
  const terminal = terminals.open('synthetic-project', 1, 'owner', { shell: 'powershell', cols: 80, rows: 20 },
    (id, signal, launch) => launch(directory, {}, undefined, {
      tryTake: () => locks.tryAcquire('physical-folder', id),
      take: async (active, waiting) => { await locks.acquire('physical-folder', id, active, waiting); launched = true; },
      join: () => locks.recover('physical-folder', id), release: () => locks.release(id),
      other: () => locks.holder('physical-folder', id) === undefined ? undefined : {},
    }));
  assert.equal(terminal.waiting, true);
  assert.equal(terminals.list('synthetic-project', 'owner').sessions[0]?.waiting, true);
  assert.equal(launched, false);
  await terminals.closeSession('synthetic-project', 'owner', terminal.id);
  assert.equal(locks.holder('physical-folder'), 'apply');
  locks.release('apply');
  assert.equal(locks.holder('physical-folder'), undefined);
  assert.equal(launched, false);
});

// Field report on 1.0.41 (P6): an open terminal held its project folder from the moment its tab opened until it was
// closed, although `ping` had long ended, and an assistant's file write waited more than 288 s behind the idle prompt.
test('an open terminal holds its project folder only while it runs a program', {
  skip: process.platform !== 'win32', timeout: 240_000,
}, async t => {
  const directory = mkdtempSync(join(process.env.OEP_DATA_DIR!, 'tw-'));
  const folder = 'physical-folder';
  const project = 'synthetic-project';
  const locks = new ProjectLocks();
  const jobs = new ProjectWriterJobs(directory, locks);
  const terminals = new ProjectTerminals(directory);
  t.after(async () => { await terminals.close(); jobs.close(); rmSync(directory, { recursive: true, force: true }); });
  const stop = new AbortController();
  const terminal = terminals.open(project, 1, 'owner', { shell: 'powershell', cols: 200, rows: 50 },
    (id, signal, launch) => jobs.standby(folder, 'terminal:' + project + ':' + id, { kind: 'terminal', project }, signal,
      (job, hold) => launch(directory, {}, job, hold)));
  // The terminal's output and status frames, as its page receives them.
  const frames: { data?: string; waiting?: boolean; conflict?: boolean; ended?: boolean }[] = [];
  let text = '';
  const response = { writableLength: 0, destroyed: false, on: () => response, writeHead: () => response, flushHeaders: () => {},
    write: (chunk: string) => {
      for (const part of chunk.split('\n\n')) {
        if (!part.startsWith('data: ')) continue;
        const frame = JSON.parse(part.slice(6));
        frames.push(frame);
        if (frame.data) text += frame.data;
      }
      return true;
    }, end: () => {}, destroy: () => {} };
  terminals.stream(project, 'owner', terminal.id, { after: 0 }, response as unknown as ServerResponse);
  const until = async (check: () => boolean, ms: number, what: string) => {
    const started = Date.now();
    while (!check()) {
      if (Date.now() - started > ms) throw new Error('Timed out: ' + what + '\n' + text.slice(-600));
      await delay(50);
    }
    return Date.now() - started;
  };
  const type = (input: string) => terminals.input(project, 'owner', terminal.id, { text: input });
  // A marker the shell prints but that never appears in the echo of the typed command.
  const mark = (name: string) => ({ command: "[Console]::WriteLine('" + name + "-' + 'DONE')", printed: () => text.includes(name + '-DONE') });
  const free = () => locks.holder(folder) === undefined;
  const session = () => terminals.list(project, 'owner').sessions[0];

  // The tab is open and the shell shows its prompt: nothing holds the folder and another writer takes it at once.
  await until(() => /PS [^\r\n]*>/.test(text), 60_000, 'the first prompt');
  assert.equal(free(), true, 'an idle shell does not hold the folder');
  assert.equal(session().waiting, false);
  assert.equal(locks.tryAcquire(folder, 'assistant'), true);
  locks.release('assistant');
  await delay(1_500);
  assert.equal(free(), true);

  // A command that ends by itself. The folder is taken before the input reaches the shell and freed soon after the end.
  const natural = mark('NATURAL');
  type('ping -n 3 127.0.0.1 > $null; ' + natural.command + '\r');
  assert.equal(free(), false, 'input takes the folder before the shell sees it');
  const writer = locks.holder(folder)!;
  assert.match(writer, /^writer:/);
  await delay(1_000);
  assert.equal(natural.printed(), false);
  assert.equal(locks.tryAcquire(folder, 'assistant'), false, 'the running program keeps the folder');
  await until(natural.printed, 30_000, 'ping to end');
  // The folder is given back after 2.5 s of quiet and a fresh report (review F5: one second was too short).
  const released = await until(free, 6_000, 'the folder after a natural end');
  assert.ok(released >= 1_500 && released < 4_500, 'freed about three seconds after the end: ' + released + ' ms');

  // A program left in the background keeps the folder after the prompt returned, until it ends.
  const background = mark('BACKGROUND');
  type("Start-Process ping -ArgumentList '-n','7','127.0.0.1' -WindowStyle Hidden; " + background.command + '\r');
  await until(background.printed, 30_000, 'the prompt after starting a background program');
  await delay(2_500);
  assert.equal(free(), false, 'a background child is still a program of this terminal');
  await until(free, 20_000, 'the folder after the background program ended');

  // Ctrl+C ends a long program, and the folder is free within a couple of seconds.
  type('ping -n 120 127.0.0.1\r');
  await delay(2_000);
  assert.equal(free(), false);
  type('\x03');
  const interrupted = await until(free, 6_000, 'the folder after Ctrl+C');
  assert.ok(interrupted < 4_500, 'freed about three seconds after Ctrl+C: ' + interrupted + ' ms');

  // While another writer holds the folder, input waits (the terminal says so) and runs when that writer is done.
  await locks.acquire(folder, 'assistant', stop.signal);
  const blocked = mark('BLOCKED');
  type(blocked.command + '\r');
  await until(() => session().waiting, 5_000, 'the waiting status');
  assert.ok(frames.some(frame => frame.waiting === true));
  await delay(1_200);
  assert.equal(blocked.printed(), false, 'nothing runs while the other writer is at work');
  assert.equal(locks.holder(folder), 'assistant');
  locks.release('assistant');
  await until(blocked.printed, 15_000, 'the held input to run');
  assert.equal(session().waiting, false);
  await until(free, 6_000, 'the folder after the held command');

  // A program that starts by itself while another writer is at work cannot be held back: both are recorded as writers.
  const delayed = mark('DELAYED');
  type('Start-Sleep -Seconds 5; ping -n 5 127.0.0.1 > $null; ' + delayed.command + '\r');
  await until(free, 4_500, 'the folder while the shell only sleeps');
  assert.equal(locks.tryAcquire(folder, 'assistant'), true);
  await until(() => locks.holder(folder, 'assistant') === writer, 15_000, 'the delayed program to be recorded as a writer');
  assert.equal(session().waiting, false);
  await until(() => frames.some(frame => frame.conflict === true), 3_000, 'the conflict notice');
  await until(delayed.printed, 30_000, 'the delayed program to end');
  await until(() => locks.holder(folder, 'assistant') === undefined, 6_000, 'the terminal to leave the folder');
  assert.equal(frames.at(-1)?.conflict, false);
  assert.equal(locks.holder(folder), 'assistant');
  locks.release('assistant');

  // A restarted adapter finds the Job's record: it reserves the folder while the Job has processes, idle or not, and
  // frees it on proof that the Job is empty.
  const restartedLocks = new ProjectLocks();
  const restarted = new ProjectWriterJobs(directory, restartedLocks);
  t.after(() => restarted.close());
  assert.equal(restartedLocks.holder(folder), writer);
  await delay(4_000);
  assert.equal(restartedLocks.holder(folder), writer, 'a live Job keeps its folder after a restart');
  assert.equal(free(), true, 'the running adapter still treats the idle terminal as no writer');

  // Closing the terminal ends its Job. Nothing holds the folder afterwards, here or in the restarted adapter.
  await terminals.closeSession(project, 'owner', terminal.id);
  assert.equal(jobs.has(writer.slice('writer:'.length)), false);
  assert.equal(free(), true);
  await until(() => restartedLocks.holder(folder) === undefined, 30_000, 'the restarted adapter to free the folder');
});

/** Opens a real PowerShell terminal in a writer Job and collects what its page would receive. */
function openedTerminal(t: { after(run: () => unknown): void }, prefix: string, observe?: (id: string, stop: boolean) => Promise<number>) {
  const directory = mkdtempSync(join(process.env.OEP_DATA_DIR!, prefix));
  const folder = 'physical-folder';
  const project = 'synthetic-project';
  const locks = new ProjectLocks();
  const jobs = observe ? new ProjectWriterJobs(directory, locks, observe) : new ProjectWriterJobs(directory, locks);
  const terminals = new ProjectTerminals(directory);
  t.after(async () => {
    await terminals.close();
    jobs.close();
    // A terminal whose wrapper was ended has processes that take a moment to leave their folder.
    for (let attempt = 0; ; attempt++) {
      try { rmSync(directory, { recursive: true, force: true }); break; }
      catch (error) {
        if (attempt >= 50) throw error;
        await delay(200);
      }
    }
  });
  const terminal = terminals.open(project, 1, 'owner', { shell: 'powershell', cols: 200, rows: 50 },
    (id, signal, launch) => jobs.standby(folder, 'terminal:' + project + ':' + id, { kind: 'terminal', project }, signal,
      (job, hold) => launch(directory, {}, job, hold)));
  let text = '';
  const response = { writableLength: 0, destroyed: false, on: () => response, writeHead: () => response, flushHeaders: () => {},
    write: (chunk: string) => {
      for (const part of chunk.split('\n\n')) if (part.startsWith('data: ')) text += JSON.parse(part.slice(6)).data ?? '';
      return true;
    }, end: () => {}, destroy: () => {} };
  terminals.stream(project, 'owner', terminal.id, { after: 0 }, response as unknown as ServerResponse);
  const until = async (check: () => boolean, ms: number, what: string) => {
    const started = Date.now();
    while (!check()) {
      if (Date.now() - started > ms) throw new Error('Timed out: ' + what + '\n' + text.slice(-600));
      await delay(50);
    }
    return Date.now() - started;
  };
  return { locks, jobs, terminals, terminal, folder, project, directory, until,
    type: (input: string) => terminals.input(project, 'owner', terminal.id, { text: input }),
    // A marker the shell prints but that never appears in the echo of the typed command.
    mark: (name: string) => ({ command: "[Console]::WriteLine('" + name + "-' + 'DONE')", printed: () => text.includes(name + '-DONE') }),
    free: () => locks.holder(folder) === undefined, prompt: () => /PS [^\r\n]*>/.test(text) };
}

// Review of the 1.0.41 field fixes (F1): the worker's first report of the Job arrives before the shell exists. Input sent
// at that moment (a command from the chat into a new terminal, or the owner typing ahead) fixed the terminal's own
// processes without the shell, so the shell counted as a program for good and the folder was never given back.
test('input sent before the shell exists runs, and the folder is given back when its command ends', {
  skip: process.platform !== 'win32', timeout: 240_000,
}, async t => {
  const { jobs, locks, terminals, terminal, folder, project, type, mark, until, free, prompt } = openedTerminal(t, 'te-');
  // Typed as soon as the terminal is open: no prompt yet, and no report of the Job either.
  const early = mark('EARLY');
  type('ping -n 2 127.0.0.1 > $null; ' + early.command + '\r');
  assert.equal(prompt(), false, 'the input was sent before the prompt');
  await until(early.printed, 90_000, 'the early command to run');
  const released = await until(free, 8_000, 'the folder after the early command ended');
  assert.ok(released >= 1_000, 'the folder stays taken for the quiet time: ' + released + ' ms');
  assert.equal(terminals.list(project, 'owner').sessions[0].ended, false);
  await delay(3_000);
  assert.equal(free(), true, 'the idle shell is not taken for a program');

  // F5: a program that starts two seconds after Enter and prints nothing finds the folder still taken.
  const late = mark('LATE');
  type('Start-Sleep -Seconds 2; ping -n 3 127.0.0.1 > $null; ' + late.command + '\r');
  let gap = false;
  await until(() => { gap ||= free(); return late.printed(); }, 60_000, 'the late program to end');
  assert.equal(gap, false, 'the folder was given back before the late program started');
  await until(free, 8_000, 'the folder after the late program');

  // F6: a program left behind keeps the folder. A waiting writer is told its name, and can end just that program.
  const daemon = mark('DAEMON');
  type("Start-Process ping -ArgumentList '-n','600','127.0.0.1' -WindowStyle Hidden; " + daemon.command + '\r');
  await until(daemon.printed, 30_000, 'the prompt after starting the background program');
  const writer = locks.holder(folder)!;
  assert.match(writer, /^writer:/);
  await until(() => Boolean(jobs.blocker(writer)?.programs?.length), 5_000, 'the names of the programs');
  const blocker = jobs.blocker(writer)!;
  assert.equal(blocker.kind, 'terminal');
  assert.deepEqual(blocker.programs!.map(name => name.toLowerCase()), ['ping.exe'], 'programs are named by file name only');
  await delay(3_500);
  assert.equal(free(), false, 'the background program still holds the folder');
  assert.equal(await jobs.stopPrograms(writer.slice('writer:'.length), project), true);
  await until(free, 8_000, 'the folder after its program was ended');
  assert.equal(jobs.blocker(writer)?.programs, undefined);
  // The terminal itself was not stopped: its shell still answers.
  assert.equal(terminals.list(project, 'owner').sessions[0].ended, false);
  const after = mark('AFTER');
  type(after.command + '\r');
  await until(after.printed, 15_000, 'the shell after its program was ended');
  await until(free, 8_000, 'the folder after the last command');
  // A process that is not in this terminal's Job is never ended, whatever is asked for.
  const outsider = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
  t.after(() => { outsider.kill(); });
  await once(outsider, 'spawn');
  const created = (await promisify(execFile)(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', '(Get-Process -Id ' + outsider.pid + ').StartTime.ToFileTimeUtc()'], { windowsHide: true })).stdout.trim();
  assert.match(created, /^\d+$/);
  await endJobProcesses(writer.slice('writer:'.length), [outsider.pid + ':' + created]);
  await delay(500);
  assert.equal(outsider.exitCode, null, 'a process outside the Job was ended');
  await terminals.closeSession(project, 'owner', terminal.id);
});

// F4: when a terminal ended, its own clean-up released the reservation its Job had just taken back, so a Job that still
// reported processes lost its folder.
test('a terminal that ends while its Job still reports processes leaves the folder with that Job', {
  skip: process.platform !== 'win32', timeout: 180_000,
}, async t => {
  // An observer that always reports a live process, as for a Job whose program outlives the terminal's wrapper.
  const { jobs, locks, terminals, terminal, folder, project, type, mark, until, prompt } = openedTerminal(t, 'tk-', async () => 1);
  await until(prompt, 90_000, 'the first prompt');
  const ran = mark('RAN');
  type(ran.command + '\r');
  // The prompt can be drawn a moment before a report lists the shell; the input takes the folder when it is passed on.
  await until(() => locks.holder(folder) !== undefined, 5_000, 'the input to take the folder');
  const writer = locks.holder(folder)!;
  assert.match(writer, /^writer:/);
  await until(ran.printed, 15_000, 'the command');
  await terminals.closeSession(project, 'owner', terminal.id);
  assert.equal(jobs.has(writer.slice('writer:'.length)), true, 'the Job is still recorded');
  assert.equal(locks.holder(folder), writer, 'the Job keeps its folder');
  assert.equal(locks.tryAcquire(folder, 'assistant'), false);
});

// Field report on 1.0.42 (P6). After a Ctrl+C round in a second terminal of a project, the assistant's commands in that
// folder reported `terminal-stopped` four times in a row while the terminal was idle, and once the file had been written
// although the tool reported failure. Every failure that was not one of OEP's own answers was reported under that code,
// including a command that reached its time limit: ending a command in a writer Job aborts the Job's signal, and that
// was read as "stopped". A command now reports how it ended, and 「停止這些程式」 frees the folder as soon as the
// programs are verified gone (it took 8.2 s).
test('with two terminals on one project, the assistant’s commands run after Ctrl+C in the second and report how they ended', {
  skip: process.platform !== 'win32', timeout: 300_000,
}, async t => {
  const directory = mkdtempSync(join(process.env.OEP_DATA_DIR!, 'tt-'));
  const folder = 'physical-folder';
  const project = 'synthetic-project';
  const locks = new ProjectLocks();
  const jobs = new ProjectWriterJobs(directory, locks);
  const terminals = new ProjectTerminals(directory);
  t.after(async () => {
    await terminals.close();
    jobs.close();
    for (let attempt = 0; ; attempt++) {
      try { rmSync(directory, { recursive: true, force: true }); break; }
      catch (error) {
        if (attempt >= 50) throw error;
        await delay(200);
      }
    }
  });
  const open = () => {
    const terminal = terminals.open(project, 1, 'owner', { shell: 'powershell', cols: 200, rows: 50 },
      (id, signal, launch) => jobs.standby(folder, 'terminal:' + project + ':' + id, { kind: 'terminal', project }, signal,
        (job, hold) => launch(directory, {}, job, hold)));
    const page = { text: '' };
    const response = { writableLength: 0, destroyed: false, on: () => response, writeHead: () => response, flushHeaders: () => {},
      write: (chunk: string) => {
        for (const part of chunk.split('\n\n')) if (part.startsWith('data: ')) page.text += JSON.parse(part.slice(6)).data ?? '';
        return true;
      }, end: () => {}, destroy: () => {} };
    terminals.stream(project, 'owner', terminal.id, { after: 0 }, response as unknown as ServerResponse);
    return { id: terminal.id, type: (input: string) => terminals.input(project, 'owner', terminal.id, { text: input }),
      prompt: () => /PS [^\r\n]*>/.test(page.text), printed: (marker: string) => page.text.includes(marker) };
  };
  const until = async (check: () => boolean, ms: number, what: string) => {
    const started = Date.now();
    while (!check()) {
      if (Date.now() - started > ms) throw new Error('Timed out: ' + what);
      await delay(25);
    }
    return Date.now() - started;
  };
  const free = () => locks.holder(folder) === undefined;
  const env = { ...terminalFolderEnvironment(), PATH: dirname(process.execPath) };
  // What the chat does for an assistant's command in the project folder: take the folder, then run it in a writer Job.
  let commands = 0;
  const assistant = (script: string, timeoutSeconds?: number) => {
    const owner = 'job:synthetic-run:' + ++commands;
    const signal = new AbortController().signal;
    return locks.run(folder, owner, signal, () => jobs.run(folder, owner, { kind: 'command', project }, signal, (job, active) =>
      runTerminalFolder(directory, { program: 'node', args: ['-e', script], files: [], highRisk: true, folder: true, timeoutSeconds },
        active, text => text, env, job)));
  };
  const write = (name: string) => assistant("require('node:fs').writeFileSync('" + name + "', 'written'); console.log('WROTE')");

  const first = open();
  await until(first.prompt, 90_000, 'the prompt of the first terminal');
  const second = open();
  await until(second.prompt, 90_000, 'the prompt of the second terminal');
  assert.equal(free(), true, 'two idle terminals hold nothing');

  // A Ctrl+C round in the second terminal: the assistant's command waits behind the program and runs when it is over.
  second.type('ping -n 120 127.0.0.1\r');
  await delay(2_000);
  assert.equal(free(), false);
  const behind = write('behind.txt');
  await delay(500);
  second.type('\x03');
  const interrupted = Date.now();
  const waited = await behind;
  assert.deepEqual([waited.exitCode, waited.error, waited.stdout.trim()], [0, undefined, 'WROTE']);
  assert.equal(readFileSync(join(directory, 'behind.txt'), 'utf8'), 'written');
  assert.ok(Date.now() - interrupted < 9_000, 'the command ran soon after Ctrl+C: ' + (Date.now() - interrupted) + ' ms');

  // Both terminals are idle. Four commands in a row run and say what they did.
  for (let index = 0; index < 4; index++) {
    await until(free, 15_000, 'the folder before command ' + index);
    const result = await write('idle-' + index + '.txt');
    assert.deepEqual([result.exitCode, result.error, result.isError], [0, undefined, undefined], 'command ' + index);
    assert.equal(readFileSync(join(directory, 'idle-' + index + '.txt'), 'utf8'), 'written');
  }

  // A command that reaches its time limit after it wrote a file says "timeout", returns what it printed, and tells the
  // assistant that files may have changed. It used to be reported as "terminal-stopped" with nothing else.
  await until(free, 15_000, 'the folder before the long command');
  // The time limit runs from the start of the wrapper, which takes seconds on a busy machine before the program starts.
  const limited = await assistant("require('node:fs').writeFileSync('limited.txt', 'written'); console.log('WROTE'); setInterval(() => {}, 1000)", 15);
  assert.deepEqual([limited.error, limited.isError, limited.stopped, limited.note], ['terminal-timeout', true, true, terminalStoppedNote]);
  assert.match(limited.stdout, /WROTE/);
  assert.equal(readFileSync(join(directory, 'limited.txt'), 'utf8'), 'written');

  // A program left behind in the second terminal holds the folder. 「停止這些程式」 ends it and the folder is free as
  // soon as that is verified: the terminal's own wrapper ends the program, and no quiet time is waited for.
  await until(free, 15_000, 'the folder before the background program');
  second.type("Start-Process ping -ArgumentList '-n','600','127.0.0.1' -WindowStyle Hidden; [Console]::WriteLine('DAEMON-' + 'UP')\r");
  await until(() => second.printed('DAEMON-UP'), 30_000, 'the background program');
  const writer = locks.holder(folder)!;
  assert.match(writer, /^writer:/);
  await until(() => Boolean(jobs.blocker(writer)?.programs?.length), 5_000, 'the names of the programs');
  // Later than the quiet time after the last input, so that only the stop decides.
  await delay(3_000);
  assert.equal(free(), false, 'the background program holds the folder');
  const waiting = write('after-stop.txt');
  const asked = Date.now();
  assert.equal(await jobs.stopPrograms(writer.slice('writer:'.length), project), true);
  const released = await until(() => !locks.holds(folder, writer), 5_000, 'the folder after the programs were ended');
  assert.ok(Date.now() - asked < 3_000, 'the folder is free within about a second of the stop: ' + (Date.now() - asked) + ' ms (' + released + ' ms after it returned)');
  assert.equal((await waiting).exitCode, 0);
  assert.equal(terminals.list(project, 'owner').sessions.every(session => !session.ended), true, 'both terminals are still open');
  second.type("[Console]::WriteLine('STILL-' + 'HERE')\r");
  await until(() => second.printed('STILL-HERE'), 15_000, 'the shell of the second terminal');
});

// Review of the 1.0.42 field fixes. After 「停止這些程式」 the folder was given back as soon as a second report showed no
// program, about 300 ms later, although the shell went on: a loop that runs the program again got its folder handed to
// the assistant between two runs. A shell that still prints is not done, so the folder now stays with it.
test('after its programs were stopped, a terminal that keeps printing keeps the folder', {
  skip: process.platform !== 'win32', timeout: 240_000,
}, async t => {
  const { jobs, locks, terminals, terminal, folder, project, directory, type, until, free, prompt } = openedTerminal(t, 'ts-');
  await until(prompt, 90_000, 'the first prompt');
  // A program left behind, and a shell that goes on by itself and prints, as a loop does between two runs of a program.
  type("Start-Process ping -ArgumentList '-n','600','127.0.0.1' -WindowStyle Hidden; " +
    "while ($true) { [Console]::WriteLine('TICK-' + 'OUT'); Start-Sleep -Milliseconds 100 }\r");
  await until(() => !free(), 10_000, 'the input to take the folder');
  const writer = locks.holder(folder)!;
  const id = writer.slice('writer:'.length);
  await until(() => Boolean(jobs.blocker(writer)?.programs?.length), 15_000, 'the names of the programs');
  // Later than the quiet time after the last input, so that the input is not what keeps the folder.
  await delay(3_000);

  // A request that is too long for the wrapper is left where it is, so the adapter does not take it for answered and
  // ends the programs the other way.
  const request = join(directory, 'project-writer-jobs', id + '.end');
  writeFileSync(request, Array.from({ length: 400 }, (_, index) => (100_000 + index) + ':133800000000000000').join(','));
  await delay(1_000);
  assert.equal(existsSync(request), true, 'the wrapper took a request it cannot use');
  rmSync(request);

  assert.equal(await jobs.stopPrograms(id, project), true, 'the program is ended');
  assert.equal(jobs.blocker(writer)?.programs, undefined);
  await delay(2_500);
  assert.equal(locks.holds(folder, writer), true, 'the folder was given back while the shell still prints');
  // The loop ends, the shell prints its prompt and is quiet: the usual rule gives the folder back.
  type('\x03');
  await until(free, 10_000, 'the folder after the loop ended');
  await terminals.closeSession(project, 'owner', terminal.id);
});

// Field report on 1.0.43: a loop that prints held the folder, which is right, but the waiting status offered no action
// that fits. Nothing in the Job can be ended then: the shell itself is at work. The stop action now interrupts the
// shell's command the way Ctrl+C does, keeps the terminal, and the folder comes back by the usual rule.
test('the stop action interrupts a shell that keeps printing, keeps the terminal, and can still stop the terminal', {
  skip: process.platform !== 'win32', timeout: 240_000,
}, async t => {
  const { jobs, locks, terminals, terminal, folder, project, type, until, free, prompt } = openedTerminal(t, 'ti-');
  await until(prompt, 90_000, 'the first prompt');
  const session = () => terminals.list(project, 'owner').sessions[0];
  type("while ($true) { [Console]::WriteLine('TICK-' + 'OUT'); Start-Sleep -Milliseconds 300 }\r");
  await until(() => !free(), 10_000, 'the input to take the folder');
  const writer = locks.holder(folder)!;
  const id = writer.slice('writer:'.length);
  // Later than the quiet time after the input: only the printing keeps the folder now.
  await delay(3_500);
  assert.equal(locks.holds(folder, writer), true, 'a shell that prints keeps the folder');
  // The waiting status names no program and says that the shell's own command can be interrupted.
  assert.deepEqual([jobs.blocker(writer)?.programs, jobs.blocker(writer)?.shell], [undefined, true]);
  const asked = Date.now();
  assert.equal(await jobs.interruptWriter(id, project), true, 'the loop was interrupted');
  const took = Date.now() - asked;
  assert.ok(took >= 2_000 && took < 5_000, 'the folder came back after the quiet time, not before: ' + took + ' ms');
  assert.equal(free(), true);
  assert.equal(session().ended, false, 'the terminal is still open');

  // A command that does not end on Ctrl+C keeps the folder: the action says so, and stopping the terminal is the way out.
  type("[Console]::TreatControlCAsInput = $true; while ($true) { [Console]::WriteLine('TICK-' + 'DEAF'); Start-Sleep -Milliseconds 300 }\r");
  await until(() => !free(), 10_000, 'the second loop to take the folder');
  await delay(1_000);
  assert.equal(await jobs.interruptWriter(id, project), false, 'the loop went on');
  assert.equal(locks.holds(folder, writer), true, 'a shell that goes on printing keeps the folder');
  assert.equal(await jobs.stop(id, project), true);
  await until(free, 10_000, 'the folder after the terminal was stopped');
  await until(() => terminals.list(project, 'owner').sessions[0]?.ended !== false, 10_000, 'the terminal to end');
});
