import { gunzipSync, unzipSync } from 'fflate';

// The desktop flavor passes { node: false }: it runs Node scripts on its Electron executable.
export async function bundleRuntimes(files, pin, wheels, download, read, { node: withNode = true } = {}) {
  const nodeBase = 'https://nodejs.org/dist/v' + pin.node.version + '/';
  if (withNode) {
    const sumsResponse = await fetch(nodeBase + 'SHASUMS256.txt', { signal: AbortSignal.timeout(30_000) });
    if (!sumsResponse.ok || !(await sumsResponse.text()).split(/\r?\n/).includes(pin.node.sha256 + '  ' + pin.node.archive)) {
      throw new Error('Node.js upstream checksum mismatch');
    }
  }
  const nodeSource = nodeBase + pin.node.archive;
  const pythonSource = 'https://www.python.org/ftp/python/' + pin.python.version + '/' + pin.python.archive;
  const [nodeZip, pythonZip, ...wheelZips] = await Promise.all([
    withNode ? download(nodeSource, pin.node.sha256) : undefined, download(pythonSource, pin.python.sha256),
    ...wheels.map((item) => download(item.source, item.sha256)),
  ]);
  if (withNode) {
    const nodePrefix = pin.node.archive.slice(0, -4) + '/';
    const node = unzipSync(nodeZip, { filter: ({ name }) => ['node.exe', 'LICENSE'].some((file) => name === nodePrefix + file) });
    files['vendor/node/node.exe'] = node[nodePrefix + 'node.exe'];
    files['vendor/node/LICENSE'] = node[nodePrefix + 'LICENSE'];
  }
  const python = unzipSync(pythonZip);
  for (const [name, bytes] of Object.entries(python)) if (!name.endsWith('/')) files['vendor/python/' + name] = bytes;
  const pth = 'vendor/python/python312._pth';
  files[pth] = Buffer.concat([files[pth], Buffer.from('\r\nLib\\site-packages\r\n')]);
  for (const wheel of wheelZips) {
    for (const [name, bytes] of Object.entries(unzipSync(wheel))) {
      if (name.endsWith('/')) continue;
      if (!/^[\w.+/-]+$/.test(name) || name.split('/').some((part) => !part || part === '.' || part === '..') ||
          name.split('/')[0].endsWith('.data')) throw new Error('Unsupported wheel layout');
      const path = 'vendor/python/Lib/site-packages/' + name;
      if (path in files) throw new Error('Duplicate wheel file');
      files[path] = bytes;
    }
  }
  const searxng = pin.searxng ? await bundleSearxng(files, pin.searxng, download, read) : [];
  return [
    ...searxng,
    ...(withNode ? [{ name: 'Node.js', version: pin.node.version, type: 'framework', purl: 'pkg:generic/nodejs@' + pin.node.version,
      source: nodeSource, sha256: pin.node.sha256, license: 'MIT', text: Buffer.from(files['vendor/node/LICENSE']).toString('utf8') }] : []),
    { name: 'Python', version: pin.python.version, type: 'framework', purl: 'pkg:generic/cpython@' + pin.python.version,
      source: pythonSource, sha256: pin.python.sha256, license: 'Python-2.0.1', text: Buffer.from(python['LICENSE.txt']).toString('utf8') },
  ];
}

const safeName = (name) => /^[\w.+@/-]+$/.test(name) && !name.split('/').some((part) => !part || part === '.' || part === '..');

/** Reads a POSIX tar archive with pax and GNU long names. Only regular files and folders are reported. */
export function untar(bytes) {
  const entries = [];
  const field = (start, length) => {
    let end = start;
    while (end < start + length && bytes[end]) end++;
    return Buffer.from(bytes.subarray(start, end)).toString('utf8');
  };
  let offset = 0;
  let pending;
  while (offset + 512 <= bytes.length) {
    const start = offset;
    const header = bytes.subarray(start, start + 512);
    if (header.every((byte) => byte === 0)) break;
    const size = parseInt(field(start + 124, 12).trim() || '0', 8);
    if (!Number.isSafeInteger(size) || size < 0) throw new Error('Unsupported tar entry');
    const type = header[156] ? String.fromCharCode(header[156]) : '0';
    const prefix = field(start + 345, 155);
    const data = bytes.subarray(start + 512, start + 512 + size);
    offset = start + 512 + Math.ceil(size / 512) * 512;
    if (type === 'g') continue;
    if (type === 'x') {
      const records = Buffer.from(data).toString('utf8');
      for (let index = 0; index < records.length;) {
        const space = records.indexOf(' ', index);
        const length = Number(records.slice(index, space));
        if (!(length > 0)) break;
        const record = records.slice(space + 1, index + length - 1);
        if (record.startsWith('path=')) pending = record.slice(5);
        index += length;
      }
      continue;
    }
    if (type === 'L') { pending = Buffer.from(data).toString('utf8').replace(/\0+$/, ''); continue; }
    const name = pending ?? (prefix ? prefix + '/' : '') + field(start, 100);
    pending = undefined;
    entries.push({ name, type: type === '0' || type === '7' ? 'file' : type === '5' ? 'directory' : 'other', data });
  }
  return entries;
}

function wheelNotice(name, archive) {
  const texts = Object.keys(archive).filter((path) => /\.dist-info\/(?:licen[cs]es\/.+|(?:licen[cs]e|copying|notice|authors)[^/]*)$/i.test(path) &&
    !path.endsWith('/')).sort();
  if (!texts.length) throw new Error('Missing license text in wheel ' + name);
  return texts.map((path) => Buffer.from(archive[path]).toString('utf8')).join('\n\n');
}

/**
 * Bundles SearXNG for the local fallback search (DECISIONS 2026-11-28). The pinned source archive provides searx/,
 * LICENSE and requirements.txt only: the full tree has a file name Windows rejects. Wheels go to a private
 * site-packages folder so OEP's own Python workers keep their environment. OEP adds the launcher, the pwd shim and a
 * frozen version file, and ships the AGPL-3.0 license with the exact source reference.
 */
export async function bundleSearxng(files, pin, download, read) {
  const base = 'https://files.pythonhosted.org/packages/';
  const prefix = 'searxng-' + pin.commit + '/';
  const [archive, ...wheels] = await Promise.all([download(pin.archive, pin.sha256),
    ...pin.wheels.map((wheel) => download(base + wheel.file, wheel.sha256))]);
  let license;
  for (const entry of untar(gunzipSync(archive))) {
    if (entry.type !== 'file' || !entry.name.startsWith(prefix)) continue;
    const name = entry.name.slice(prefix.length);
    if (name !== 'LICENSE' && name !== 'requirements.txt' && !name.startsWith('searx/')) continue;
    if (!safeName(name)) throw new Error('Unsupported SearXNG file name');
    files['vendor/searxng/' + name] = Uint8Array.from(entry.data);
    if (name === 'LICENSE') license = Buffer.from(entry.data).toString('utf8');
  }
  if (!license || !files['vendor/searxng/searx/webapp.py']) throw new Error('SearXNG archive is incomplete');
  const version = '1.0.0+' + pin.date.replaceAll('-', '') + '.' + pin.commit.slice(0, 8);
  const additions = {
    'vendor/searxng/launcher.py': read('workers/searxng/launcher.py'),
    'vendor/searxng/shim/pwd.py': read('workers/searxng/shim/pwd.py'),
    'vendor/searxng/searx/version_frozen.py': Buffer.from('# SPDX-License-Identifier: AGPL-3.0-or-later\n' +
      '# Frozen by OEP from the pinned source archive, so SearXNG does not call git at startup.\n' +
      'VERSION_STRING = "' + version + '"\nVERSION_TAG = "' + version + '"\nDOCKER_TAG = ""\n' +
      'GIT_URL = "https://github.com/searxng/searxng"\nGIT_BRANCH = "master"\n'),
  };
  if (Object.keys(additions).some((path) => path in files)) throw new Error('Duplicate SearXNG file');
  Object.assign(files, additions);
  const fence = '`'.repeat(3);
  files['vendor/searxng/SOURCE.md'] = Buffer.from(['# SearXNG corresponding source', '',
    'OEP runs SearXNG unmodified as a separate local process for its fallback web search. SearXNG is licensed under the',
    'GNU Affero General Public License v3.0 or later (see LICENSE in this folder).', '',
    '- Upstream commit: ' + pin.commit + ' (' + pin.date + ')', '- Source tree: ' + pin.source,
    '- Source archive: ' + pin.archive, '- Archive SHA-256: ' + pin.sha256, '',
    'OEP includes only `searx/`, `LICENSE` and `requirements.txt` from that archive and adds these files, shown in full below:', '',
    ...Object.entries(additions).flatMap(([path, bytes]) => ['## ' + path.slice('vendor/searxng/'.length), '', fence + 'python',
      Buffer.from(bytes).toString('utf8').trimEnd(), fence, '']),
    'Python dependencies are the unmodified wheels pinned in config/runtime.pin.json, unpacked in site-packages/.', ''].join('\n'));
  const components = [{ name: 'SearXNG', version: pin.commit, type: 'application', license: pin.license,
    purl: 'pkg:github/searxng/searxng@' + pin.commit, source: pin.archive, sha256: pin.sha256,
    text: license + '\n\nCorresponding source: ' + pin.source + ' (archive ' + pin.archive + ', SHA-256 ' + pin.sha256 +
      '). OEP additions are listed in full in vendor/searxng/SOURCE.md.' }];
  for (const [index, bytes] of wheels.entries()) {
    const wheel = pin.wheels[index];
    const unpacked = unzipSync(bytes);
    for (const [name, data] of Object.entries(unpacked)) {
      if (name.endsWith('/')) continue;
      if (!/^[\w.+/-]+$/.test(name) || name.split('/').some((part) => !part || part === '.' || part === '..') ||
          name.split('/')[0].endsWith('.data')) throw new Error('Unsupported wheel layout');
      const path = 'vendor/searxng/site-packages/' + name;
      if (path in files) throw new Error('Duplicate wheel file');
      files[path] = data;
    }
    components.push({ name: wheel.name, version: wheel.version, type: 'library', license: wheel.license,
      purl: 'pkg:pypi/' + wheel.name.toLowerCase() + '@' + wheel.version, source: base + wheel.file, sha256: wheel.sha256,
      text: wheelNotice(wheel.name, unpacked) });
  }
  const curl = pin.wheels.find((wheel) => wheel.name === 'curl-cffi');
  if (curl) {
    components.push({ name: 'libcurl-impersonate bundled in curl_cffi', version: curl.version, type: 'library',
      license: 'curl AND MIT AND Apache-2.0 AND OpenSSL AND ISC AND Zlib AND BSD-3-Clause',
      purl: 'pkg:generic/curl-cffi-libcurl-impersonate@' + curl.version, source: base + curl.file, sha256: curl.sha256,
      text: Buffer.from(read('scripts/release/licenses/curl-cffi-bundled.license')).toString('utf8') });
  }
  return components;
}
