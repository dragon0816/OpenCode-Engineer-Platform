import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadConfig, loopback } from '../../apps/kb-server/src/config.ts';
import { namedTunnel } from '../../apps/kb-server/src/operations.ts';
import { branchName, scanPush } from '../../apps/kb-server/src/push-scan.ts';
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
    assert.deepEqual(state.replay(kb, 'main', 0).map(item => ({ ...item })), [recorded]);
    assert.equal(state.replay(kb, 'other', 0).length, 0);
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
