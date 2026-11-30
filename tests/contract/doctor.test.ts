import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { strFromU8, unzipSync } from 'fflate';
import { Doctor, doctorAreas } from '../../apps/adapter/src/runs/doctor.ts';
import { maintenanceReaders } from '../../apps/adapter/src/runs/doctor-maintenance.ts';
import { StartupReadiness } from '../../apps/adapter/src/runs/startup-readiness.ts';
import { helperSetupCommand } from '../../apps/adapter/src/runs/doctor-helper-command.ts';

test('Doctor projects all areas to fixed redacted fields and exports the preview exactly', () => {
  const fixtures = {
    gateway: ['configured', true], search: ['source', 'bing'], 'web-reading': ['edgeDetected', true],
    settings: ['workflows', false], helpers: ['enabled', 1], marketplace: ['portal', 'online'],
    plugins: ['pending', 4], mcp: ['transport', 'stdio'], maintenance: ['phase', 'committed'],
    backups: ['dataSpace', 'over-50GiB'], versions: ['oep', '1.0.18'],
  } as const;
  const now = Date.parse('2026-11-29T05:26:34Z');
  const doctor = new Doctor(() => now);
  const privateContents = 'Synthetic document marker';
  const credentialedURL = ['https:', '//', 'owner', ':', 'synthetic-secret', '@example.invalid/path?key=hidden'].join('');
  for (const area of doctorAreas) {
    const empty = doctor.status(area);
    assert.ok('freshness' in empty);
    assert.equal(empty.status, 'unknown');
    assert.equal(empty.freshness, 'absent');
    const [key, value] = fixtures[area];
    doctor.readFrom(area, () => ({ status: 'ok', reason: credentialedURL, at: now - 15_000,
      values: { [key]: value, privateContents, credentialedURL, apiKey: 'synthetic-key' } }));
    const result = doctor.status(area);
    assert.ok('values' in result);
    assert.equal(result.status, 'ok');
    assert.deepEqual(result.values, { [key]: value });
    assert.deepEqual(result.reasonCodes, []);
  }
  const ref = doctor.setItem('mcp', 'secret-id', () => ({ values: { transport: 'stdio' } }));
  assert.deepEqual(doctor.status('helpers', ref), { state: 'error', code: 'unknown_item' });
  assert.deepEqual(doctor.status('mcp', ref, 'unlisted-fixture'), { state: 'error', code: 'unknown_item' });
  doctor.status('mcp', undefined, 'listed-fixture');
  assert.ok('values' in doctor.status('mcp', ref, 'listed-fixture'));
  doctor.event('mcp', credentialedURL);
  doctor.event('mcp', 'startup-not-ready');
  const report = doctor.report(doctorAreas);
  const files = Object.fromEntries(Object.entries(unzipSync(report.zip)).map(([name, bytes]) => [name, strFromU8(bytes)]));
  assert.deepEqual(files, report.files);
  assert.ok(files['diagnostics.json'].includes('2026-11-29T05:26Z'));
  assert.ok(files['events.json'].includes('startup-not-ready'));
  for (const forbidden of [privateContents, credentialedURL, 'synthetic-key', 'secret-id', ref]) {
    assert.ok(!Object.values(files).join('').includes(forbidden));
  }
});

test('Doctor reads the last startup failure stage without exposing marker diagnostics', t => {
  const root = resolve(process.env.OEP_DATA_DIR ?? '.phase0/tmp');
  mkdirSync(root, { recursive: true });
  const data = mkdtempSync(join(root, 'doctor-start-'));
  t.after(() => rmSync(data, { recursive: true, force: true }));
  mkdirSync(join(data, 'web'));
  const marker = join(data, 'web', 'startup-failed');
  const doctor = new Doctor();
  maintenanceReaders(doctor, data);
  writeFileSync(marker, JSON.stringify({ stage: 'opencode-version-timeout', stderr: 'synthetic private diagnostics' }));
  const result = doctor.status('maintenance');
  assert.ok('values' in result);
  assert.deepEqual(result.values, { startupStage: 'opencode-version-timeout' });
  writeFileSync(marker, JSON.stringify({ stage: 'synthetic private diagnostics' }));
  const invalid = doctor.status('maintenance');
  assert.ok('values' in invalid);
  assert.deepEqual(invalid.values, {});
});

test('helper setup computes a pin from selected x64 bytes and checks the current setup script',
  { skip: process.platform !== 'win32' }, t => {
    const root = resolve(process.env.OEP_DATA_DIR ?? '.phase0/tmp');
    mkdirSync(root, { recursive: true });
    const dir = mkdtempSync(join(root, 'doctor-pin-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const script = join(dir, 'setup.ps1');
    const cli = join(dir, "synthetic owner's cli.exe");
    const scriptBytes = Buffer.from('# Synthetic setup fixture');
    const pin = createHash('sha256').update(scriptBytes).digest('hex');
    const exe = Buffer.alloc(192);
    exe.write('MZ', 0);
    exe.writeUInt32LE(64, 60);
    exe.writeUInt32LE(0x4550, 64);
    exe.writeUInt16LE(0x8664, 68);
    exe.writeUInt16LE(0x20b, 88);
    writeFileSync(script, scriptBytes);
    writeFileSync(cli, exe);
    const generated = helperSetupCommand('codex_cli', script, dir, cli, '1.2.3', undefined, pin);
    assert.ok(generated.includes("synthetic owner''s cli.exe'"));
    assert.ok(generated.includes("$codexVersion = '1.2.3'"));
    assert.ok(generated.includes(createHash('sha256').update(exe).digest('hex')));
    assert.ok(generated.endsWith('-CodexExe $codexExe -CodexVersion $codexVersion -CodexSha256 $codexSha256'));
    assert.throws(() => helperSetupCommand('codex_cli', script, dir, cli, '1.2.3', undefined, '0'.repeat(64)), /pin_unavailable/);
    assert.throws(() => helperSetupCommand('codex_cli', script, dir, cli, undefined, undefined, pin), /pin_unavailable/);
  });

test('startup evidence distinguishes a missing broker, unclassified first turn and recovery', () => {
  const startup = new StartupReadiness();
  startup.runtime();
  startup.broker();
  const first = startup.begin();
  first.phase('broker');
  first.finish('failed', false);
  assert.equal(startup.status().reason, 'startup-not-ready');
  startup.begin().finish('verified', true);
  assert.equal(startup.status().values.recovered, true);
  const later = new StartupReadiness();
  later.runtime();
  later.broker();
  const attempt = later.begin();
  attempt.phase('prompt');
  attempt.finish('failed', false);
  assert.equal(later.status().reason, 'first-turn-unclassified');
});
