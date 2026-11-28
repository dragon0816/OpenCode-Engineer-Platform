import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { gzipSync, zipSync } from 'fflate';
import { bundleSearxng, untar } from '../../scripts/release/bundled.mjs';
import { classify, complianceArtifacts } from '../../scripts/release/compliance.mjs';

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const pin = JSON.parse(readFileSync('config/runtime.pin.json', 'utf8'));

/** A minimal POSIX tar writer for fixtures, with optional pax path records. */
function tar(entries: { name: string; data?: string; type?: '0' | '5'; pax?: boolean }[]) {
  const blocks: Buffer[] = [];
  const header = (name: string, size: number, type: string) => {
    const block = Buffer.alloc(512);
    block.write(name.slice(0, 99), 0, 'utf8');
    block.write('0000644\0', 100);
    block.write('0000000\0', 108);
    block.write('0000000\0', 116);
    block.write(size.toString(8).padStart(11, '0') + '\0', 124);
    block.write('00000000000\0', 136);
    block.write(type, 156);
    block.write('ustar\0', 257);
    block.write('00', 263);
    block.fill(' ', 148, 156);
    let sum = 0;
    for (const byte of block) sum += byte;
    block.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
    return block;
  };
  const pad = (data: Buffer) => Buffer.concat([data, Buffer.alloc((512 - data.length % 512) % 512)]);
  blocks.push(header('pax_global_header', 52, 'g'), pad(Buffer.from('52 comment=b5605b8f2fa2591108ab8e3f4fc16e88f7d66fe4\n')));
  for (const entry of entries) {
    const data = Buffer.from(entry.data ?? '');
    if (entry.pax) {
      const record = ` path=${entry.name}\n`;
      let length = record.length + 2;
      while (String(length).length + record.length !== length) length = String(length).length + record.length;
      const pax = Buffer.from(length + record);
      blocks.push(header('PaxHeader', pax.length, 'x'), pad(pax));
    }
    blocks.push(header(entry.pax ? 'truncated-name' : entry.name, data.length, entry.type ?? '0'), pad(data));
  }
  blocks.push(Buffer.alloc(1024));
  return new Uint8Array(Buffer.concat(blocks));
}

test('the release pin covers SearXNG and its 36 wheels with hashes and known licenses', () => {
  assert.match(pin.searxng.commit, /^[a-f0-9]{40}$/);
  assert.match(pin.searxng.sha256, /^[a-f0-9]{64}$/);
  assert.equal(pin.searxng.archive, 'https://codeload.github.com/searxng/searxng/tar.gz/' + pin.searxng.commit);
  assert.equal(pin.searxng.wheels.length, 36);
  for (const wheel of pin.searxng.wheels) {
    assert.match(wheel.sha256, /^[a-f0-9]{64}$/, wheel.name);
    assert.match(wheel.file, /^[a-f0-9]{2}\/[a-f0-9]{2}\/[a-f0-9]{60}\/[\w.+-]+\.whl$/, wheel.name);
    assert.match(wheel.file, /(?:none-any|cp312-win_amd64|abi3-win_amd64)\.whl$/, wheel.name);
    assert.equal(classify(wheel.license), wheel.license === 'MPL-2.0' ? 'weak copyleft' : 'permissive', wheel.name);
  }
  assert.ok(pin.searxng.wheels.some((wheel: { name: string; license: string }) => wheel.name === 'certifi' && wheel.license === 'MPL-2.0'));
});

test('bundling SearXNG keeps only searx/, adds the launcher, shim and source reference, and lists every license', async () => {
  const prefix = `searxng-${pin.searxng.commit}/`;
  const archive = gzipSync(tar([
    { name: prefix, type: '5' },
    { name: prefix + 'LICENSE', data: 'GNU AFFERO GENERAL PUBLIC LICENSE\nVersion 3, 19 November 2007\n' + 'Synthetic license text. '.repeat(20) },
    { name: prefix + 'requirements.txt', data: 'flask==3.1.3\n' },
    { name: prefix + 'searx/webapp.py', data: '# synthetic webapp\n' },
    { name: prefix + 'searx/static/themes/simple/' + 'very-long-folder-name/'.repeat(5) + 'app.min.js', data: 'void 0;', pax: true },
    // The full tree has this Windows-invalid name; it must be left out.
    { name: prefix + 'utils/templates/etc/uwsgi/apps-archlinux/searxng.conf:socket', data: 'x' },
    { name: prefix + 'docs/index.rst', data: 'docs' },
  ]));
  const wheels = new Map<string, Uint8Array>();
  const fixturePin = { ...pin.searxng, sha256: sha(archive), wheels: pin.searxng.wheels.map((wheel: { name: string; version: string }) => {
    const module = wheel.name.toLowerCase().replace(/-/g, '_');
    const bytes = zipSync({ [`${module}/__init__.py`]: new TextEncoder().encode('# synthetic\n'),
      [`${module}-${wheel.version}.dist-info/licenses/LICENSE`]: new TextEncoder().encode(`Synthetic license for ${wheel.name}. `.repeat(8)) },
    { mtime: new Date(2000, 0, 1) });
    const file = `00/00/${'0'.repeat(60)}/${module}-${wheel.version}-py3-none-any.whl`;
    wheels.set('https://files.pythonhosted.org/packages/' + file, bytes);
    return { ...wheel, file, sha256: sha(bytes) };
  }) };
  const downloads: string[] = [];
  const download = async (url: string, expected: string) => {
    downloads.push(url);
    const bytes = url === fixturePin.archive ? archive : wheels.get(url);
    assert.ok(bytes, url);
    assert.equal(sha(bytes), expected);
    return bytes;
  };
  const files: Record<string, Uint8Array> = {};
  const components = await bundleSearxng(files, fixturePin, download, (path: string) => readFileSync(path));
  assert.equal(downloads.length, 37);
  const names = Object.keys(files).filter(path => path.startsWith('vendor/searxng/') && !path.includes('/site-packages/')).sort();
  assert.deepEqual(names, ['vendor/searxng/LICENSE', 'vendor/searxng/SOURCE.md', 'vendor/searxng/launcher.py', 'vendor/searxng/requirements.txt',
    'vendor/searxng/searx/static/themes/simple/' + 'very-long-folder-name/'.repeat(5) + 'app.min.js',
    'vendor/searxng/searx/version_frozen.py', 'vendor/searxng/searx/webapp.py', 'vendor/searxng/shim/pwd.py']);
  assert.deepEqual(Buffer.from(files['vendor/searxng/launcher.py']), readFileSync('workers/searxng/launcher.py'));
  assert.deepEqual(Buffer.from(files['vendor/searxng/shim/pwd.py']), readFileSync('workers/searxng/shim/pwd.py'));
  assert.match(Buffer.from(files['vendor/searxng/searx/version_frozen.py']).toString(), /VERSION_STRING = "1\.0\.0\+20261126\.b5605b8f"/);
  const source = Buffer.from(files['vendor/searxng/SOURCE.md']).toString();
  assert.ok(source.includes(fixturePin.archive) && source.includes(fixturePin.sha256));
  assert.ok(source.includes(readFileSync('workers/searxng/shim/pwd.py', 'utf8').trim()), 'the shim is published in full');
  assert.ok(files['vendor/searxng/site-packages/curl_cffi/__init__.py']);
  assert.ok(!Object.keys(files).some(path => path.startsWith('vendor/python/')), 'OEP’s own Python environment is untouched');
  assert.deepEqual(components.slice(0, 1).map(component => [component.name, component.license, component.purl]),
    [['SearXNG', 'AGPL-3.0-or-later', 'pkg:github/searxng/searxng@' + pin.searxng.commit]]);
  assert.equal(components.length, 38);
  // The AGPL component passes only through its reviewed allowlist entry, and every notice reaches the release files.
  const artifacts = complianceArtifacts(components);
  const notice = Buffer.from(artifacts.NOTICE).toString();
  const licenses = Buffer.from(artifacts['THIRD_PARTY_LICENSES.md']).toString();
  assert.match(notice, /SearXNG b5605b8f\S+ \(AGPL-3\.0-or-later\)/);
  assert.match(notice, /certifi \S+ \(MPL-2\.0\)/);
  assert.match(notice, /libcurl-impersonate bundled in curl_cffi 0\.17\.0/);
  for (const text of ['GNU AFFERO GENERAL PUBLIC LICENSE', 'BoringSSL', 'nghttp2', 'zstd', 'c-ares', 'ngtcp2', 'nghttp3', 'zlib']) {
    assert.ok(licenses.includes(text), text);
  }
  assert.throws(() => complianceArtifacts([{ ...components[0], purl: 'pkg:github/searxng/searxng@0000000' }]), /SearXNG/);
});

test('the tar reader follows pax and GNU long names', () => {
  const entries = untar(tar([{ name: 'a/' + 'b'.repeat(120) + '/c.txt', data: 'long', pax: true }, { name: 'short.txt', data: 'x' }]));
  assert.deepEqual(entries.map(entry => [entry.name, entry.type, Buffer.from(entry.data).toString()]),
    [['a/' + 'b'.repeat(120) + '/c.txt', 'file', 'long'], ['short.txt', 'file', 'x']]);
});
