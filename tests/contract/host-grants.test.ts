import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { HttpError } from '../../apps/adapter/src/http/errors.ts';
import { HostGrants } from '../../apps/adapter/src/runs/host-grants.ts';
import { officeCall, officeTargets } from '../../apps/adapter/src/runs/office-input.ts';
import { guardedFixtureDirectory } from '../project-test-directory.ts';

test('host grants pin a plain local directory and enforce access, expiry and revocation', () => {
  const root = guardedFixtureDirectory('oep-grant-');
  using db = new DatabaseSync(':memory:');
  db.exec(readFileSync('apps/adapter/migrations/035_host_grants.sql', 'utf8'));
  let now = 1_000;
  const data = join(root, 'data');
  const allowed = join(root, 'allowed');
  const target = join(root, 'target');
  const linked = join(allowed, 'shortcut');
  mkdirSync(data);
  mkdirSync(allowed);
  mkdirSync(target);
  symlinkSync(target, linked, process.platform === 'win32' ? 'junction' : 'dir');
  const grants = new HostGrants(db, [data], work => work(), () => now);
  const approve = (resource: string, expiresAt?: number) => grants.approve({ kind: 'folder', resource, mode: 'read', expiresAt });
  try {
    assert.throws(() => approve(root), HttpError);
    assert.throws(() => approve(data), HttpError);
    assert.throws(() => approve('relative'), HttpError);
    assert.throws(() => approve(linked), HttpError);
    assert.throws(() => approve(allowed, now), HttpError);
    const grant = approve(allowed, now + 1);
    assert.equal(grants.require(grant).id, grant.id);
    assert.throws(() => grants.folderPath(grant as typeof grant & { kind: 'folder'; mode: 'read' }, 'shortcut/file.xlsx'), HttpError);
    assert.throws(() => grants.require({ id: grant.id, kind: 'folder', mode: 'read-write' }), HttpError);
    assert.throws(() => grants.require({ id: grant.id, kind: 'outlook', mode: 'drafts-only' }), HttpError);
    now++;
    assert.throws(() => grants.require(grant), HttpError);
    const office = grants.approve({ kind: 'outlook', mode: 'drafts-only' });
    assert.equal(grants.require(office).id, office.id);
    grants.revoke(office.id);
    assert.throws(() => grants.require(office), HttpError);
    assert.ok(!grants.list().some(item => item.id === office.id));
    const pinned = approve(allowed);
    rmSync(allowed, { recursive: true });
    mkdirSync(allowed);
    assert.throws(() => grants.require(pinned), HttpError);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('Office schemas limit paths, sheet ranges, cell shapes and draft inputs', () => {
  const grant = randomUUID();
  const excel = { path: 'sub/demo.xlsx', range: 'B4:C5', sheet: '測試' };
  assert.ok(officeCall(officeTargets.excelRead, { grant, request: excel }));
  assert.ok(officeCall(officeTargets.excelWrite, { grant, request: { ...excel, values: [[1, null], [true, 'value']] } }));
  for (const request of [
    { ...excel, path: '../demo.xlsx' }, { ...excel, path: 'demo.xlsx:stream' }, { ...excel, path: 'demo.xlsm' },
    { ...excel, range: 'XFE1' }, { ...excel, range: 'B4:A1' }, { ...excel, range: 'A1:B600' }, { ...excel, sheet: '[Workbook]Sheet1' },
    { ...excel, range: 'A1:B1,A3:B3' }, { ...excel, recalculate: 'true' },
  ]) assert.equal(officeCall(officeTargets.excelRead, { grant, request }), undefined);
  assert.equal(officeCall(officeTargets.excelWrite, { grant, request: { ...excel, values: [[1]] } }), undefined);
  assert.equal(officeCall(officeTargets.word, { grant, request: { path: 'demo.docx', fields: { name: 'sample' } } }), undefined);
  const outlook = { recipients: ['sample@example.invalid'], subject: 'Draft', body: 'Plain text' };
  assert.ok(officeCall(officeTargets.outlook, { grant, request: outlook }));
  assert.equal(officeCall(officeTargets.outlook, { grant, request: { ...outlook, send: true } }), undefined);
  assert.equal(officeCall(officeTargets.outlook, { grant, request: { ...outlook, recipients: ['sample@example.invalid; other@example.invalid'] } }), undefined);
  assert.equal(officeCall(officeTargets.outlook, { grant, request: { ...outlook, attachments: [{ grant: randomUUID(), path: 'file.txt' }] } }), undefined);
});
