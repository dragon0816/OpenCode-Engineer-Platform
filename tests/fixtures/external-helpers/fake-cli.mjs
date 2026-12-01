// A synthetic helper CLI. OEP starts it directly, as the owner, through a .cmd launcher:
// node fake-cli.mjs <provider> <mode> <CLI arguments>.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [provider, mode, ...flags] = process.argv.slice(2);
const file = fileURLToPath(import.meta.url);
const cursor = provider === 'cursor_agent';
const gemini = provider === 'gemini_cli';
const geminiRun = ['--output-format', 'json', '--approval-mode', 'auto_edit', '--skip-trust', '--extensions', 'none',
  '--exclude-tools', 'run_shell_command,web_fetch,google_web_search,save_memory'];
if (provider === 'grandchild') {
  if (mode === 'edit') writeFileSync('subagent.txt', 'Synthetic subagent change');
  setInterval(() => {}, 1000);
} else if (provider === 'child') {
  const child = spawn(process.execPath, [file, 'grandchild', mode ?? 'idle'], { stdio: 'ignore', windowsHide: true });
  child.once('spawn', () => writeFileSync('child-ready.txt', JSON.stringify([process.pid, child.pid])));
  setInterval(() => {}, 1000);
} else if (flags.includes('--version')) {
  if (mode === 'no-version') console.log('synthetic unrecognized version');
  else console.log(cursor ? '2026.11.22-e9042b2' : provider === 'codex_cli' ? 'codex-cli 1.2.3' : gemini ? '1.2.3' : '1.2.3 (Claude Code)');
} else if (flags.includes('status')) {
  // OEP answers Gemini's status itself, from the files Gemini keeps in the owner's profile.
  assert.equal(gemini, false);
  assert.equal(Object.keys(process.env).some((key) => key.toUpperCase().startsWith('OEP_')), false);
  const signedIn = mode !== 'signed-out';
  if (cursor) assert.deepEqual(flags, ['status', '--format', 'json']);
  console.log(cursor ? JSON.stringify({ status: signedIn ? 'authenticated' : 'unauthenticated', isAuthenticated: signedIn }) :
    provider === 'codex_cli' ? (signedIn ? 'Logged in using ChatGPT' : 'Not logged in') :
    JSON.stringify({ loggedIn: signedIn, authMethod: signedIn ? 'claude.ai' : 'none', email: 'synthetic@example.test' }));
  process.exitCode = signedIn || cursor ? 0 : 1;
} else {
  const task = readFileSync(0, 'utf8');
  assert.match(task, /^Synthetic owner task/);
  if (gemini) {
    assert.deepEqual(flags, geminiRun);
    assert.equal(process.env.NO_BROWSER, 'true');
    assert.equal(process.env.GOOGLE_GENAI_USE_GCA, 'true');
  } else if (cursor) {
    assert.deepEqual(flags, ['--print', '--output-format', 'json', '--sandbox', 'disabled']);
    assert.equal(process.env.NO_OPEN_BROWSER, '1');
  } else if (provider === 'codex_cli') {
    for (const flag of ['--ask-for-approval', 'never', '--json', '--ephemeral', '--ignore-user-config', '--ignore-rules',
      '--sandbox', 'workspace-write', '--skip-git-repo-check', 'features.hooks=false', 'features.multi_agent=true',
      'web_search="disabled"', 'mcp_servers={}',
      'cli_auth_credentials_store="keyring"', 'sandbox_workspace_write.network_access=false', 'windows.sandbox="mxc"']) {
      assert.ok(flags.includes(flag));
    }
    assert.equal(flags.at(-1), '-');
  } else {
    for (const flag of ['--print', '--no-session-persistence', '--safe-mode', '--restricted', 'dontAsk',
      'Read,Glob,Grep,Edit,Write,Agent', 'mcp__*']) assert.ok(flags.includes(flag));
    for (const arg of ['--tools', '--allowedTools']) {
      assert.equal(flags[flags.indexOf(arg) + 1], 'Read,Glob,Grep,Edit,Write,Agent');
    }
    // OEP passes no turn count for chat turns and delegations; Claude Code decides when to stop (owner decision 2026-12-01).
    assert.deepEqual(flags.slice(flags.indexOf('--disallowedTools') + 1),
      ['mcp__*', 'Bash', 'PowerShell', 'WebSearch', 'WebFetch', 'Agent(web-fetch)']);
  }
  // The helper runs with the owner's environment, minus OEP's own variables, in the run's work folder.
  assert.equal(Object.keys(process.env).some((key) => key.toUpperCase().startsWith('OEP_')), false);
  assert.equal(process.env.NODE_OPTIONS, undefined);
  appendFileSync(join(process.env.USERPROFILE, 'runs.jsonl'), JSON.stringify({ provider, user: userInfo().username, cwd: process.cwd(),
    ownerSetting: process.env.SYNTHETIC_OWNER_SETTING }) + '\n');
  if (task.includes('probe boundaries')) {
    assert.equal(readFileSync('oep-inputs/reference.txt', 'utf8'), 'Synthetic read-only reference');
    assert.equal(readFileSync('folder/Example.txt', 'utf8'), 'Synthetic original\n');
  }
  if (task.includes('output flood')) process.stdout.write('x'.repeat(1024 * 1024));
  else if (task.includes('nonzero')) process.exitCode = 4;
  else if (task.includes('bad output')) console.log('{broken');
  else {
    const subagentEdits = task.includes('subagent edits');
    if (task.includes('grandchildren') || subagentEdits) {
      spawn(process.execPath, [file, 'child', subagentEdits ? 'edit' : 'idle'], { stdio: 'ignore', windowsHide: true }).unref();
      await new Promise((resolve) => {
        const poll = setInterval(() => {
          try {
            readFileSync('child-ready.txt');
            if (subagentEdits) readFileSync('subagent.txt');
            clearInterval(poll);
            resolve();
          }
          catch { /* Wait for the grandchild to start. */ }
        }, 25);
      });
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (task.includes('hang')) setInterval(() => {}, 1000);
    else {
      writeFileSync('folder/Example.txt', 'Synthetic verified modification\r\n');
      writeFileSync('added.txt', 'Synthetic added file');
      if (task.includes('alternate stream')) writeFileSync('added.txt:hidden', 'Synthetic ignored stream');
      if (provider === 'codex_cli') {
        for (const type of ['thread.started', 'turn.started', 'turn.completed']) console.log(JSON.stringify({ type }));
      } else if (gemini) {
        console.log(JSON.stringify({ session_id: 'synthetic', response: 'Synthetic summary', stats: { tools: { totalCalls: 2 } } }, null, 2));
      } else console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'Synthetic summary' }));
    }
  }
}
