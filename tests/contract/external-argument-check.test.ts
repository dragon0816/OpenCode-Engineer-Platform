import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { cliArgumentChecks, cliArgumentIssue, helperDoctorReason, helperDoctorState, helperReady } from '../../apps/adapter/src/runs/external-cli.ts';
import { claudeHelpArgs, codexHelpArgs } from '../../apps/adapter/src/help/helper-mcp.ts';
import { DelegationError } from '../../apps/adapter/src/runs/delegation-ledger.ts';
import { cliReply, ExternalExecutor, type CliReceipt, type ExternalLauncher } from '../../apps/adapter/src/runs/external-executor.ts';
import type { Snapshot } from '../../apps/adapter/src/runs/external-ledger.ts';
import { canonical, sha256 } from '../../packages/knowledge/src/snapshot.ts';

// Review of 9a90d4f: the argument check ran inside the status check, so a check that was slow or failed marked a
// working helper unavailable and made a turn wait for it.

const receipt = (stdout: string, exit = 0): CliReceipt => ({ exit, stdout, members: 1, orphans: 0 });
const help = 'Usage: synthetic [options]\n  --print\n  --output-format <format>\n  --sandbox <mode>\n  -h, --help';

/** A synthetic Cursor Agent: signed in, and its help answers as `answer` decides. */
function launcher(answer: (args: string[], signal: AbortSignal) => Promise<CliReceipt>, identity = 'C:/synthetic/cursor-agent.cmd') {
  const asked: string[][] = [];
  const cli: ExternalLauncher = {
    async connect() {
      return { identity,
        async probe(args, signal) {
          asked.push(args);
          if (args[0] === '--version') return receipt('2026.11.22-e9042b2');
          if (args[0] === 'status') return receipt('{"status":"authenticated","isAuthenticated":true}');
          return answer(args, signal);
        },
        async run() { throw new Error('not used'); } };
    },
  };
  return { cli, asked, helps: () => asked.filter(args => args.at(-1) === '--help').length };
}
const root = () => mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), 'oep-argument-check-'));
const hung = (_args: string[], signal: AbortSignal) => new Promise<CliReceipt>((_resolve, reject) =>
  signal.addEventListener('abort', () => reject(new Error('stopped')), { once: true }));

test('the argument probe checks the help MCP flags and accepts a compatible CLI', () => {
  const claude = cliArgumentChecks('claude_code', '2.1.330', claudeHelpArgs('mcp.json', 'settings.json'));
  const options = claude[0];
  assert.equal(options.kind, 'options');
  for (const flag of ['--mcp-config', '--strict-mcp-config', '--settings', '--append-system-prompt', '--no-chrome']) {
    assert.ok(options.listed.includes(flag), flag);
  }
  assert.deepEqual(options.args, ['--help']);
  const compatible = [...options.listed, '--help'].join('\n');
  assert.equal(cliArgumentIssue(options, receipt(compatible)), undefined);
  assert.equal(cliArgumentIssue(options, receipt(compatible.replace('--strict-mcp-config\n', ''))),
    'Not listed by --help: --strict-mcp-config');

  const mcp = codexHelpArgs('http://127.0.0.1:1');
  const codex = cliArgumentChecks('codex_cli', '0.171.0', mcp);
  const config = codex.find(item => item.kind === 'config' && item.args.includes(mcp[1]));
  assert.ok(config);
  assert.deepEqual(config.args.slice(-2), ['login', 'status']);
  assert.equal(cliArgumentIssue(config, receipt('Not logged in', 1)), undefined);
});

test('a helper is ready before its arguments are checked, and a check that hangs changes nothing', async () => {
  const folder = root();
  try {
    const fake = launcher(hung);
    const executor = new ExternalExecutor(folder, fake.cli, { argumentCheckMs: 300 });
    const started = performance.now();
    const status = await executor.refresh('cursor_agent', AbortSignal.timeout(10_000));
    // The status check waited for the argument check's own time, not for the caller's.
    assert.ok(performance.now() - started < 3_000);
    assert.deepEqual(status, { installation: 'detected', version: '2026.11.22-e9042b2', login: 'signedIn' });
    assert.equal(helperReady(status), true);
    assert.equal(helperDoctorState(status), 'ok');

    // The caller's time running out during the check does not make the helper unavailable either.
    const slow = new ExternalExecutor(folder, launcher(hung).cli, { argumentCheckMs: 5_000 });
    const early = await slow.refresh('cursor_agent', AbortSignal.timeout(200));
    assert.equal(helperReady(early), true);
    assert.equal(helperReady(slow.status('cursor_agent')), true);
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

test('a check that fails or cannot be read leaves the helper ready and without a note', async () => {
  const folder = root();
  try {
    for (const answer of [async () => { throw new Error('synthetic failure'); },
      async () => ({ ...receipt('', null as unknown as number), exit: null }),
      async () => ({ ...receipt(''), reason: 'external-cli-start-failed' as const })]) {
      const executor = new ExternalExecutor(folder, launcher(answer).cli, { argumentCheckMs: 2_000 });
      const status = await executor.refresh('cursor_agent', AbortSignal.timeout(10_000));
      assert.equal(helperReady(status), true);
      assert.equal(status.arguments, undefined);
    }
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

test('a timed-out Gemini options probe is reported separately from argument rejection', async () => {
  const folder = root();
  try {
    const cli: ExternalLauncher = { connect: async () => ({
      async probe(args, signal) {
        if (args[0] === '--version') return receipt('0.71.1');
        if (!args.length) return receipt('{"authType":"oauth-personal"}');
        return hung(args, signal);
      },
      async run() { throw new Error('not used'); },
    }) };
    const executor = new ExternalExecutor(folder, cli, { argumentCheckMs: 50 });
    const [status] = await Promise.all([executor.refresh('gemini_cli', AbortSignal.timeout(10_000)), delay(100)]);
    assert.equal(helperReady(status), true);
    assert.equal(status.issue, 'options-probe-timeout');
    assert.equal(status.arguments, undefined);
    assert.equal(helperDoctorReason(status), 'options-probe-timeout');
    assert.equal(helperDoctorState(status), 'degraded');
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

test('the argument check is asked once per version and program, and its note never changes readiness', async () => {
  const folder = root();
  try {
    const accepted = launcher(async () => receipt(help));
    const executor = new ExternalExecutor(folder, accepted.cli);
    assert.equal((await executor.refresh('cursor_agent', AbortSignal.timeout(10_000))).arguments, undefined);
    const asked = accepted.helps();
    assert.equal(asked, 2, 'the options and the run’s own arguments');
    await executor.refresh('cursor_agent', AbortSignal.timeout(10_000));
    await executor.refresh('cursor_agent', AbortSignal.timeout(10_000));
    assert.equal(accepted.helps(), asked, 'a finished check is kept');
    // The owner's own recheck asks the program again.
    await executor.refresh('cursor_agent', AbortSignal.timeout(10_000), true);
    assert.equal(accepted.helps(), asked * 2);

    // A CLI that does not list an option OEP passes gets the note, at once on later checks, and stays ready.
    const rejecting = launcher(async () => receipt(help.replace('  --sandbox <mode>\n', '')));
    const other = new ExternalExecutor(folder, rejecting.cli);
    const first = await other.refresh('cursor_agent', AbortSignal.timeout(10_000));
    assert.equal(first.arguments, 'Not listed by --help: --sandbox');
    assert.equal(helperReady(first), true);
    const again = await other.refresh('cursor_agent', AbortSignal.timeout(10_000));
    assert.equal(again.arguments, 'Not listed by --help: --sandbox');
    assert.equal(rejecting.helps(), 1, 'asked once: the first check that speaks against the arguments ends it');

    // Another program of the same version is asked on its own.
    let path = 'C:/synthetic/a/cursor-agent.cmd';
    const moved = launcher(async () => receipt(help));
    const cli: ExternalLauncher = { connect: async (provider, signal) => ({ ...await moved.cli.connect(provider, signal), identity: path }) };
    const third = new ExternalExecutor(folder, cli);
    await third.refresh('cursor_agent', AbortSignal.timeout(10_000));
    path = 'C:/synthetic/b/cursor-agent.cmd';
    await third.refresh('cursor_agent', AbortSignal.timeout(10_000));
    assert.equal(moved.helps(), 4);
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

test('a failed run’s output loses the secrets OEP knows before it is cut', async () => {
  // Review of 9a90d4f: the executor read a failed run without the removal of known secrets. The kept tail was cut
  // first, and a secret the cut ran through left a piece that the later removal could not recognize.
  const secret = 'synthetic known secret alpha beta gamma delta';
  const redact = (text: string) => text.replaceAll(secret, '[redacted]');
  // The last 800 characters start inside the secret.
  const stderr = 'Error: usage limit reached. The key was ' + secret + ' ' + 'word '.repeat(156).trim();
  const failed = (run: () => unknown) => { try { run(); } catch (error) { return error as DelegationError; } throw new Error('no failure'); };
  const reply = { exit: 1, stdout: '', stderr, members: 1, orphans: 0 };
  const cut = failed(() => cliReply('cursor_agent', reply, true, () => 'unused', redact));
  assert.equal(cut.code, 'external-cli-quota');
  assert.ok(cut.diagnostics?.stderr && [...cut.diagnostics.stderr].length <= 800);
  for (const piece of ['alpha', 'gamma', 'delta']) assert.ok(!JSON.stringify([cut.detail, cut.diagnostics]).includes(piece), piece);
  // Without the removal the cut leaves such a piece: this is what the executor did.
  assert.ok(failed(() => cliReply('cursor_agent', reply, true, () => 'unused')).diagnostics?.stderr?.includes('delta'));

  // The executor hands its own removal to every failed run.
  const folder = root();
  try {
    const cli: ExternalLauncher = { connect: async () => ({
      async probe(args) { return receipt(args[0] === '--version' ? '2026.11.22-e9042b2' : '{"status":"authenticated","isAuthenticated":true}'); },
      async run(_args, _copy, _signal, release) { await release(); return reply; },
    }) };
    const executor = new ExternalExecutor(folder, cli, { redact });
    const id = randomUUID();
    const content = Buffer.from('Synthetic owner task');
    const manifest = { task: { sourceId: id, kind: 'owner_text' as const, name: 'message.txt', sha256: sha256(content), bytes: content.length,
      provenance: { operation: 'synthetic' }, parents: [] }, inputs: [] };
    const snapshot: Snapshot = { id, sessionId: id, parentRunId: id, provider: 'cursor_agent', settingsRevision: 1,
      digest: sha256(canonical({ manifest })), manifest, content };
    const signal = AbortSignal.timeout(60_000);
    const error = await executor.execute(snapshot, id, {}, signal, () => {}, () => {}, () => {}, () => {}).then(() => undefined, failure => failure);
    assert.ok(error instanceof DelegationError, String(error));
    assert.equal(error.code, 'external-cli-quota');
    assert.ok(error.diagnostics?.stderr);
    for (const piece of ['alpha', 'gamma', 'delta']) assert.ok(!JSON.stringify([error.detail, error.diagnostics]).includes(piece), piece);
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

test('a check that did not finish is asked again, and one that is still running is not started twice', async () => {
  const folder = root();
  try {
    let slow = true;
    const fake = launcher(async (args, signal) => slow ? hung(args, signal) : receipt(help));
    const executor = new ExternalExecutor(folder, fake.cli, { argumentCheckMs: 400 });
    const both = [executor.refresh('cursor_agent', AbortSignal.timeout(10_000)), executor.refresh('cursor_agent', AbortSignal.timeout(10_000))];
    await delay(50);
    assert.equal(fake.helps(), 1, 'one check for two status checks at the same time');
    await Promise.all(both);
    slow = false;
    await executor.refresh('cursor_agent', AbortSignal.timeout(10_000));
    assert.equal(fake.helps(), 3, 'asked again, and finished this time');
    await executor.refresh('cursor_agent', AbortSignal.timeout(10_000));
    assert.equal(fake.helps(), 3);
  } finally { rmSync(folder, { recursive: true, force: true }); }
});
