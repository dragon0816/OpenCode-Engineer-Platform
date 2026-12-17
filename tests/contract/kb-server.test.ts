import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { secureDataRoot } from '../../apps/kb-server/src/acl.ts';
import { emptyOid, loadConfig, loopback, org, writeNewSecrets } from '../../apps/kb-server/src/config.ts';
import { Forge } from '../../apps/kb-server/src/forge.ts';
import { acquireRoot, namedTunnel, withRootOffline } from '../../apps/kb-server/src/operations.ts';
import { branchName, scanPush } from '../../apps/kb-server/src/push-scan.ts';
import { retainCommits } from '../../apps/kb-server/src/receive.ts';
import { Repositories } from '../../apps/kb-server/src/repositories.ts';
import { replayLimit, State } from '../../apps/kb-server/src/state.ts';
import { requireTestDataDir } from '../test-data-guard.ts';

test('KB server config keeps its administrative endpoints separate and requires HTTPS on LAN', () => {
  const OEP_KB_ROOT = join(requireTestDataDir(), 'kb-config');
  const env = { OEP_KB_ROOT, OEP_KB_LAN_PORT: '4200', OEP_KB_TUNNEL_PORT: '4203', OEP_KB_TUNNEL_ORIGIN: 'https://kb.example.com' };
  const config = loadConfig(env);
  assert.equal(config.lanOrigin, 'https://' + loopback + ':4200');
  assert.equal(new URL(config.forgeOrigin).hostname, loopback);
  assert.equal(new URL(config.internalOrigin).hostname, loopback);
  assert.throws(() => loadConfig({ ...env, OEP_KB_LAN_ORIGIN: 'http://' + loopback + ':4200' }), /HTTPS/);
  assert.throws(() => loadConfig({ ...env, OEP_KB_LAN_PORT: '4203' }), /distinct/);
  assert.throws(() => loadConfig({ ...env, OEP_KB_QUICK_TUNNEL: '1' }), /separate HTTPS tunnel/);
  const tunnel = namedTunnel(config, randomUUID(), join(OEP_KB_ROOT, 'connector.json'));
  assert.match(tunnel, /hostname: kb\.example\.com\n/);
  assert.match(tunnel, /http_status:404$/);
});

test('KB event cursor rejects another epoch, missing ranges and future positions', () => {
  const root = mkdtempSync(join(requireTestDataDir(), 'kb-cursor-'));
  const file = join(root, 'state.sqlite');
  const state = new State(file);
  try {
    const kb = randomUUID();
    const change = { kb, branch: 'main', oldOid: '0'.repeat(40), newOid: '1'.repeat(40),
      pusher: 'synthetic', time: new Date().toISOString() };
    const delivery = randomUUID();
    const recorded = state.record(delivery, change)!;
    assert.equal(state.record(delivery, change), undefined);
    assert.deepEqual(state.replay({ kb, branch: 'main' }, 0).map(item => ({ ...item })), [recorded]);
    assert.equal(state.replay({ kb, branch: 'other' }, 0).length, 0);
    const cursor = state.cursor(recorded.seq);
    assert.equal(state.parseCursor(cursor, state.latest()), recorded.seq);
    assert.equal(state.parseCursor(cursor, recorded.seq + replayLimit + 1), undefined);
    assert.equal(state.parseCursor(state.cursor(recorded.seq + 1), state.latest()), undefined);
    assert.equal(state.parseCursor(randomUUID() + ':1', state.latest()), undefined);
    const retry = new State(file);
    try {
      assert.equal(retry.serviceId, state.serviceId);
      assert.equal(retry.parseCursor(cursor, retry.latest()), recorded.seq);
    } finally { retry.close(); }
  } finally { state.close(); rmSync(root, { recursive: true, force: true }); }
});

test('KB branch validation excludes unsafe Git refs and option forms', () => {
  for (const name of ['branches/edition-1.2', 'main', 'Part_02']) assert(branchName(name));
  for (const name of ['--all', 'foo//bar', 'a..b', 'foo/.bar', 'foo.lock', 'HEAD~1', 'a b', 'branch/']) {
    assert.equal(branchName(name), false);
  }
});

test('KB receive inspection fails closed when its overall deadline is exhausted', () => {
  assert.throws(() => scanPush('', Date.now() - 1), /inspection exceeded 45 seconds/);
});

test('KB receive inspection holds attachment branches to the attachment limits', () => {
  const root = mkdtempSync(join(requireTestDataDir(), 'kb-attachments-'));
  const repository = join(root, 'kb.git');
  const run = (args: string[], input: string | Buffer = '') => execFileSync('git', args, { input, cwd: repository, windowsHide: true }).toString().trim();
  const previous = process.env.GIT_DIR;
  try {
    execFileSync('git', ['init', '--bare', '--template=', '--initial-branch=main', repository], { windowsHide: true });
    process.env.GIT_DIR = repository;
    // Writes a bundle commit in the receiving repository, as receive-pack would before the hook runs.
    const bundle = (files: [string, Buffer][]) => {
      const nested: string[] = [];
      const rows: string[] = [];
      for (const [path, data] of files) {
        const oid = run(['hash-object', '-w', '--stdin'], data);
        if (path.startsWith('files/')) nested.push(`100644 blob ${oid}\t${path.slice(6)}`);
        else rows.push(`100644 blob ${oid}\t${path}`);
      }
      if (nested.length) rows.push(`040000 tree ${run(['mktree'], nested.join('\n') + '\n')}\tfiles`);
      const tree = run(['mktree'], rows.join('\n') + '\n');
      return run(['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit-tree', tree, '-m', 'Synthetic']);
    };
    const page = (size: number, index = 0) => {
      const bytes = Buffer.concat([Buffer.from(`<p>Synthetic ${index}</p>`), Buffer.alloc(size, 'a')]);
      return ['files/' + createHash('sha256').update(bytes).digest('hex') + '.html', bytes] as [string, Buffer];
    };
    const manifest: [string, Buffer] = ['manifest.json', Buffer.from('{}\n')];
    const push = (commit: string, branch = 'oep-attachments/main') => scanPush(`${emptyOid} ${commit} refs/heads/${branch}\n`);
    const limit = /attachment limits/;
    push(bundle([manifest, page(1024)]));
    assert.throws(() => push(bundle([manifest, page(2 * 1024 * 1024)])), limit);
    assert.throws(() => push(bundle([manifest, ...Array.from({ length: 9 }, (_, index) => page(2 * 1024 * 1024 - 64, index))])), limit);
    assert.throws(() => push(bundle([manifest, ['files/notes.txt', Buffer.from('synthetic')]])), limit);
    // Other branches keep the ordinary inspection limits.
    push(bundle([manifest, page(2 * 1024 * 1024)]), 'main');
  } finally {
    if (previous === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = previous;
    rmSync(root, { recursive: true, force: true });
  }
});

test('KB ACL preflight refuses before creating a root and applies after releasing the server lock and guard',
  { skip: process.platform !== 'win32' }, () => {
    const parent = mkdtempSync(join(requireTestDataDir(), 'kb-acl-'));
    const root = join(parent, 'data');
    const config = loadConfig({ OEP_KB_ROOT: root, OEP_KB_SERVICE_ACCOUNT: 'NT AUTHORITY\\LOCAL SERVICE' });
    const offline = (apply: () => void) => withRootOffline(root, apply);
    try {
      assert.throws(() => secureDataRoot(config, offline, (_path, _account, mode) => {
        assert.equal(mode, 'preflight');
        return 'elevation';
      }), /elevated PowerShell.*系統管理員/);
      assert.equal(existsSync(root), false);

      const modes: string[] = [];
      secureDataRoot(config, offline, (path, account, mode) => {
        assert.equal(account, config.serviceAccount);
        modes.push(mode);
        if (mode === 'preflight') return 'ready';
        assert.equal(existsSync(join(path, 'server.lock')), false);
        assert.throws(() => acquireRoot(path), /ACL maintenance/);
        const guard = new DatabaseSync(join(path, 'server-guard.sqlite'));
        try { guard.exec('BEGIN EXCLUSIVE'); }
        finally { guard.close(); }
        return 'private';
      });
      assert.deepEqual(modes, ['preflight', 'secure', 'data']);
      acquireRoot(root)();
    } finally { rmSync(parent, { recursive: true, force: true }); }
  });

test('KB install parents allow creating siblings but reject replacing or changing the protected path',
  { skip: process.platform !== 'win32' }, () => {
    const script = fileURLToPath(new URL('../../scripts/windows/KB-DataAcl.ps1', import.meta.url));
    const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const command = `
      $null = . $env:OEP_KB_TEST_ACL_SCRIPT
      $acl = [Security.AccessControl.DirectorySecurity]::new()
      foreach ($entry in @(
        @{ Sddl = 'O:BAD:(A;;FA;;;BA)(A;;0x6;;;AU)'; Expected = $true },
        @{ Sddl = 'O:BAD:(A;;FA;;;BA)(A;;0x40;;;AU)'; Expected = $false },
        @{ Sddl = 'O:BAD:(A;;FA;;;BA)(A;;WD;;;AU)'; Expected = $false },
        @{ Sddl = 'O:AUD:(A;;FA;;;BA)'; Expected = $false }
      )) {
        $acl.SetSecurityDescriptorSddlForm($entry.Sddl)
        if ((Test-InstallParentAcl $acl) -ne $entry.Expected) { throw "Unexpected parent ACL result: $($entry.Sddl)" }
      }
      $acl.SetSecurityDescriptorSddlForm('O:BAD:(A;;FA;;;BA)(A;;0x6;;;AU)')
      if (-not (Test-Exposed $acl $parentTrusted $writeMask)) { throw 'The install directory itself must reject those writes.' }
      Write-Output 'checked'
    `;
    const result = execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', command], {
      encoding: 'utf8', windowsHide: true,
      env: { ...process.env, OEP_KB_TEST_ACL_SCRIPT: script, OEP_KB_ACL_MODE: 'parents', OEP_KB_ACL_ACCOUNT: '',
        OEP_KB_ACL_PATH: requireTestDataDir() },
    });
    assert.equal(result.trim(), 'checked');
  });

test('KB legacy lock explains how to recover when its PID still exists', () => {
  const root = mkdtempSync(join(requireTestDataDir(), 'kb-legacy-'));
  try {
    writeFileSync(join(root, 'server.lock'), String(process.pid));
    assert.throws(() => acquireRoot(root), /legacy KB server lock.*PID was reused.*remove server\.lock/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('KB migration baselines current branch tips once without replay events', () => {
  const root = mkdtempSync(join(requireTestDataDir(), 'kb-baseline-'));
  const file = join(root, 'state.sqlite');
  const kb = randomUUID();
  const oldOid = '1'.repeat(40);
  const newOid = '2'.repeat(40);
  const upgradedOid = '3'.repeat(40);
  const legacy = new State(file);
  legacy.record(randomUUID(), { kb, branch: 'stale', oldOid: emptyOid, newOid: oldOid,
    pusher: 'synthetic', time: new Date().toISOString() });
  legacy.db.prepare('INSERT INTO ref_state VALUES (?, ?, ?)').run(kb, 'stale', oldOid);
  legacy.db.exec('ALTER TABLE push_audit DROP COLUMN kind');
  legacy.close();
  const state = new State(file);
  try {
    assert.equal(state.hasRefBaseline(kb), false);
    const refs = [{ name: 'main', oid: newOid }];
    state.seedRefs(kb, refs);
    state.seedRefs(kb, [{ name: 'main', oid: oldOid }]);
    assert.equal(state.hasRefBaseline(kb), true);
    const sequence = state.latest();
    state.reconcile(kb, refs, sequence, changes => assert.equal(changes.length, 0));
    assert.equal(state.latest(), sequence);
    state.reconcile(kb, [{ name: 'main', oid: upgradedOid }], sequence, changes =>
      assert.deepEqual(changes.map(({ oldOid, newOid }) => [oldOid, newOid]), [[newOid, upgradedOid]]));
    assert.equal(state.replay({ kb, branch: 'main' }, sequence)[0].kind, 'reconcile');
  } finally { state.close(); rmSync(root, { recursive: true, force: true }); }
});

test('KB Git history retains and packs only old tips of deletions and non-fast-forward updates', async () => {
  const root = mkdtempSync(join(requireTestDataDir(), 'kb-history-'));
  const id = randomUUID();
  // Pad the server root so each hidden ref's lock file passes the 260-character Windows path limit on every machine.
  const lock = (base: string) => join(base, 'g', 'repos', org, 'kb-' + id + '.git', 'refs', 'oep-history', 'f'.repeat(40) + '.lock');
  const config = loadConfig({ OEP_KB_ROOT: join(root, 'p'.repeat(Math.max(1, 280 - lock(join(root, 'p')).length))) });
  assert(lock(config.root).length > 260);
  const state = new State(join(root, 'state.sqlite'));
  try {
    const cwd = join(config.repoDir, org, 'kb-' + id + '.git');
    mkdirSync(cwd, { recursive: true });
    // Only the setup needs long paths from the test; the server code under test must enable them itself.
    const git = (...args: string[]) => execFileSync('git', [
      '-c', 'core.longpaths=true', '-c', 'user.name=Synthetic Editor', '-c', 'user.email=editor@oep.invalid', ...args,
    ], { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    git('init', '--bare');
    const tree = git('mktree');
    const old = git('commit-tree', tree, '-m', 'Original branch tip');
    const fastForward = git('commit-tree', tree, '-p', old, '-m', 'Advance branch');
    const deleted = git('commit-tree', tree, '-p', old, '-m', 'Deleted branch');
    retainCommits([
      { oldOid: emptyOid, newOid: old }, { oldOid: old, newOid: fastForward },
      { oldOid: fastForward, newOid: old }, { oldOid: deleted, newOid: emptyOid },
    ], cwd);
    assert.deepEqual(git('for-each-ref', '--format=%(objectname)', 'refs/oep-history').split(/\r?\n/),
      [fastForward, deleted].sort());
    state.reserve({ id, kbId: randomUUID(), name: 'Synthetic history', kind: 'document', createdAt: new Date().toISOString(),
      owner: 'synthetic', requestKey: null, requestHash: '' });
    state.seedRefs(id, []);
    state.finish(id);
    await new Repositories(new Forge(config, writeNewSecrets(config)), state).sweepRefs();
    const packed = readFileSync(join(cwd, 'packed-refs'), 'utf8');
    for (const oid of [fastForward, deleted]) assert(packed.includes(oid + ' refs/oep-history/' + oid));
  } finally { state.close(); rmSync(root, { recursive: true, force: true }); }
});
