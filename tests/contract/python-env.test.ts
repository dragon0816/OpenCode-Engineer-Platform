import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { zipSync } from 'fflate';
import { HttpError } from '../../apps/adapter/src/http/errors.ts';
import { dataPackInfo, inspectWheel, licenseAllowed, PythonEnvironments, wheelLicense } from '../../apps/adapter/src/runs/python-env.ts';
import { sandboxPath, validateLimits } from '../../apps/adapter/src/runs/python-sandbox.ts';

const scratch = () => mkdtempSync(join(process.cwd(), '.phase0/tmp', 'python-env-'));
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const text = (value: string) => new TextEncoder().encode(value);

function wheel(options: { name?: string; version?: string; license?: string; extra?: Record<string, string>; metadataName?: string } = {}) {
  const name = options.name ?? 'synthetic_pkg';
  const version = options.version ?? '1.2.0';
  const info = `${name}-${version}.dist-info`;
  const metadata = `Metadata-Version: 2.4\nName: ${options.metadataName ?? name.replaceAll('_', '-')}\nVersion: ${version}\n` +
    (options.license === undefined ? 'License-Expression: MIT\n' : options.license ? `License-Expression: ${options.license}\n` : '') + '\nBody\n';
  const files: Record<string, Uint8Array> = {
    [`${name}/__init__.py`]: text('VALUE = 42\n'),
    [`${info}/METADATA`]: text(metadata),
    [`${info}/WHEEL`]: text('Wheel-Version: 1.0\nRoot-Is-Purelib: true\nTag: py3-none-any\n'),
    [`${info}/RECORD`]: text(''),
  };
  for (const [path, value] of Object.entries(options.extra ?? {})) files[path] = text(value);
  return Buffer.from(zipSync(files));
}

const reason = (operation: () => unknown) => {
  try { operation(); }
  catch (error) {
    assert.ok(error instanceof HttpError);
    return (error.detail.params as { reason?: string } | undefined)?.reason ?? error.detail.code;
  }
  assert.fail('Expected the wheel to be rejected');
};

test('wheel inspection pins the hash and rejects startup hooks, data layouts, copyleft and foreign platforms', () => {
  const good = wheel();
  const inspected = inspectWheel('synthetic_pkg-1.2.0-py3-none-any.whl', good, sha(good));
  assert.equal(inspected.name, 'synthetic-pkg');
  assert.equal(inspected.license, 'MIT');
  assert.equal(reason(() => inspectWheel('synthetic_pkg-1.2.0-py3-none-any.whl', good, 'a'.repeat(64))), 'hash-mismatch');
  assert.equal(reason(() => inspectWheel('synthetic_pkg-1.2.0-py3-none-any.whl', good, 'not-a-hash')), 'hash-required');
  const pth = wheel({ extra: { 'evil.pth': 'import os' } });
  assert.equal(reason(() => inspectWheel('synthetic_pkg-1.2.0-py3-none-any.whl', pth, sha(pth))), 'pth');
  const data = wheel({ extra: { 'synthetic_pkg-1.2.0.data/scripts/run.py': 'print(1)' } });
  assert.equal(reason(() => inspectWheel('synthetic_pkg-1.2.0-py3-none-any.whl', data, sha(data))), 'data-layout');
  const hook = wheel({ extra: { 'sitecustomize.py': 'print(1)' } });
  assert.equal(reason(() => inspectWheel('synthetic_pkg-1.2.0-py3-none-any.whl', hook, sha(hook))), 'startup-hook');
  const gpl = wheel({ license: 'GPL-3.0-only' });
  assert.equal(reason(() => inspectWheel('synthetic_pkg-1.2.0-py3-none-any.whl', gpl, sha(gpl))), 'license');
  const unknown = wheel({ license: '' });
  assert.equal(reason(() => inspectWheel('synthetic_pkg-1.2.0-py3-none-any.whl', unknown, sha(unknown))), 'license');
  assert.equal(reason(() => inspectWheel('synthetic_pkg-1.2.0-cp312-cp312-manylinux_2_17_x86_64.whl', good, sha(good))), 'platform');
  assert.equal(reason(() => inspectWheel('synthetic_pkg-1.2.0-cp311-cp311-win_amd64.whl', good, sha(good))), 'platform');
  assert.equal(reason(() => inspectWheel('synthetic_pkg-1.2.0.tar.gz', good, sha(good))), 'name');
  const renamed = wheel({ metadataName: 'other-package' });
  assert.equal(reason(() => inspectWheel('synthetic_pkg-1.2.0-py3-none-any.whl', renamed, sha(renamed))), 'metadata');
  const traversal = Buffer.from(zipSync({ '../escape.py': text('x'), 'synthetic_pkg-1.2.0.dist-info/METADATA': text('Name: synthetic-pkg\nVersion: 1.2.0\n') }));
  assert.equal(reason(() => inspectWheel('synthetic_pkg-1.2.0-py3-none-any.whl', traversal, sha(traversal))), 'layout');
  assert.equal(licenseAllowed('BSD-3-Clause AND MIT'), true);
  assert.equal(licenseAllowed('MPL-2.0'), true);
  assert.equal(licenseAllowed('AGPL-3.0-or-later'), false);
  assert.equal(wheelLicense(new Map([['classifier', ['License :: OSI Approved :: BSD License']]])), 'BSD-3-Clause');
});

test('each project gets its own environment; owner imports are locked and visible only to that project', () => {
  const root = scratch();
  try {
    const environments = new PythonEnvironments(root, join(root, 'no-pack'));
    const first = environments.ensure('main', 'default');
    const second = environments.ensure('main', 'project-b');
    const other = environments.ensure('lab', 'default');
    assert.equal(new Set([first.id, second.id, other.id]).size, 3);
    assert.equal(environments.ensure('main', 'default').id, first.id);
    const bytes = wheel();
    const entry = environments.importWheel(first.id, 'synthetic_pkg-1.2.0-py3-none-any.whl', bytes, sha(bytes), 1);
    assert.deepEqual(entry, { name: 'synthetic-pkg', version: '1.2.0', sha256: sha(bytes), license: 'MIT', source: 'owner-import',
      file: 'synthetic_pkg-1.2.0-py3-none-any.whl', approvedAt: 1 });
    assert.deepEqual(JSON.parse(readFileSync(join(first.directory, 'oep-env.lock.json'), 'utf8')).packages, [entry]);
    assert.equal(environments.libraries(first.id).length, 1);
    assert.ok(existsSync(join(environments.libraries(first.id)[0], 'synthetic_pkg', '__init__.py')));
    assert.deepEqual(environments.libraries(second.id), []);
    assert.deepEqual(environments.lock(other.id).packages, []);
    // A failed import leaves the previous version in place.
    assert.throws(() => environments.importWheel(first.id, 'synthetic_pkg-1.2.0-py3-none-any.whl', bytes, 'b'.repeat(64)), HttpError);
    assert.equal(environments.lock(first.id).packages[0].sha256, sha(bytes));
    environments.removePackage(first.id, 'Synthetic_Pkg');
    assert.deepEqual(environments.libraries(first.id), []);
    assert.equal(environments.list().length, 3);
    assert.throws(() => environments.describe('../escape'), HttpError);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the data pack requires a manifest and the internal mirror installs only approved pinned wheels', async () => {
  const root = scratch();
  try {
    const pack = join(root, 'pack');
    mkdirSync(pack);
    assert.equal(dataPackInfo(pack).available, false);
    writeFileSync(join(pack, 'oep-data-pack.json'), JSON.stringify({ format: 1, packages: [{ name: 'pandas', version: '3.1.1', sha256: 'x', license: 'BSD-3-Clause' }] }));
    assert.deepEqual(dataPackInfo(pack), { available: true, folder: pack, packages: [{ name: 'pandas', version: '3.1.1', license: 'BSD-3-Clause' }] });
    const environments = new PythonEnvironments(root, pack);
    const { id } = environments.ensure('main', 'default');
    assert.deepEqual(environments.libraries(id), [pack]);
    assert.deepEqual(environments.libraries(id, false), []);
    assert.deepEqual(environments.mirror(), { url: null, available: false });
    const filename = 'synthetic_pkg-1.2.0-py3-none-any.whl';
    const bytes = wheel();
    const signal = new AbortController().signal;
    const absent = async () => assert.fail('A rejected request must not reach the mirror');
    await assert.rejects(environments.installFromMirror(id, filename, sha(bytes), signal, absent),
      (error: HttpError) => error.detail.code === 'python-mirror-unavailable');
    assert.throws(() => environments.saveMirror('http://mirror.example.invalid/simple'), HttpError);
    const withLogin = new URL('https://mirror.example.invalid/simple');
    withLogin.username = 'synthetic-user';
    assert.throws(() => environments.saveMirror(withLogin.href), HttpError);
    for (const forbidden of ['https://pypi.org/simple', 'https://files.pythonhosted.org/packages', 'https://mirror.example.invalid/#local']) {
      assert.throws(() => environments.saveMirror(forbidden), HttpError);
    }
    assert.deepEqual(environments.saveMirror('https://mirror.example.invalid/simple'), { url: 'https://mirror.example.invalid/simple', available: true });
    await assert.rejects(environments.installFromMirror(id, '../' + filename, sha(bytes), signal, absent), HttpError);
    await assert.rejects(environments.installFromMirror(id, 'archive.tar.gz', sha(bytes), signal, absent), HttpError);
    const download: typeof fetch = async (url, options) => {
      assert.equal(String(url), 'https://mirror.example.invalid/simple/synthetic/' + filename);
      assert.equal(options?.redirect, 'error');
      return new Response(new Uint8Array(bytes));
    };
    const relative = 'synthetic/' + filename;
    await assert.rejects(environments.installFromMirror(id, relative, 'b'.repeat(64), signal, download), HttpError);
    const unsafe = wheel({ extra: { 'blocked.pth': 'import os' } });
    await assert.rejects(environments.installFromMirror(id, relative, sha(unsafe), signal, async () => new Response(new Uint8Array(unsafe))), HttpError);
    const installed = await environments.installFromMirror(id, relative, sha(bytes).toUpperCase(), signal, download);
    assert.equal(installed.source, 'mirror');
    assert.equal(installed.sha256, sha(bytes));
    assert.deepEqual(environments.lock(id).packages, [installed]);
    assert.ok(!JSON.stringify(environments.lock(id)).includes('mirror.example.invalid'));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('sandbox limits and output names stay within owner-set bounds', () => {
  assert.deepEqual(validateLimits({}), { timeoutSeconds: 600, memoryMiB: 1024, cpuRatePercent: 50, outputMiB: 50, outputFiles: 200 });
  assert.equal(validateLimits({ timeoutSeconds: 30 }).timeoutSeconds, 30);
  for (const value of [{ timeoutSeconds: 1 }, { memoryMiB: 100_000 }, { cpuRatePercent: 0 }, { outputFiles: 1.5 }]) {
    assert.throws(() => validateLimits(value), HttpError);
  }
  for (const good of ['report.xlsx', 'tables/summary.csv', 'Run 1 (final).json']) assert.equal(sandboxPath(good), true, good);
  for (const bad of ['../x', '/abs', 'a/b/c/d/e', 'con.txt', '.hidden', 'trailing.', 'a\\b', 'x'.repeat(130)]) assert.equal(sandboxPath(bad), false, bad);
});
