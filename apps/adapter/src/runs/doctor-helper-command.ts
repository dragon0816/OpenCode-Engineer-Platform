import { createHash } from 'node:crypto';
import { closeSync, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { basename, resolve, win32 } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { unzipSync } from 'fflate';
import { validCliVersion } from './external-cli.ts';
import type { Provider } from './external-ledger.ts';
import { plainPath } from './doctor-maintenance.ts';

const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

function chosenFile(path: string, extension: string, limit: number) {
  if (!win32.isAbsolute(path) || !/^[a-z]:[\\/]/i.test(path) || /\p{Cc}/u.test(path) || win32.extname(path).toLowerCase() !== extension) {
    throw new Error('pin_unavailable');
  }
  const absolute = resolve(path);
  plainPath(absolute);
  const before = lstatSync(absolute);
  if (!before.isFile() || before.size < 1 || before.size > limit) throw new Error('pin_unavailable');
  const file = openSync(absolute, 'r');
  try {
    const same = (stat: typeof before) => stat.isFile() && stat.ino === before.ino && stat.dev === before.dev &&
      stat.size === before.size && stat.mtimeMs === before.mtimeMs && stat.ctimeMs === before.ctimeMs;
    if (!same(fstatSync(file))) throw new Error('pin_unavailable');
    const data = Buffer.allocUnsafe(before.size);
    for (let offset = 0; offset < data.length;) {
      const count = readSync(file, data, offset, data.length - offset, offset);
      if (!count) throw new Error('pin_unavailable');
      offset += count;
    }
    if (!same(fstatSync(file)) || !same(lstatSync(absolute))) throw new Error('pin_unavailable');
    return { path: absolute, data, digest: hash(data) };
  } finally { closeSync(file); }
}

function peOffset(bytes: Buffer) {
  const offset = bytes.length >= 64 && bytes.toString('ascii', 0, 2) === 'MZ' ? bytes.readUInt32LE(60) : 0;
  if (offset >= 64 && offset + 26 <= bytes.length && bytes.readUInt32LE(offset) === 0x4550 &&
      bytes.readUInt16LE(offset + 4) === 0x8664 && bytes.readUInt16LE(offset + 24) === 0x20b) return offset;
}

function peVersion(bytes: Buffer, offset: number) {
  // Follow the PE resource directory to RT_VERSION. Resource offsets are relative to the directory,
  // while a data entry points to an RVA in the image. Accept a single consistent product version.
  try {
    const optional = offset + 24;
    const optionalSize = bytes.readUInt16LE(offset + 20);
    const sections = bytes.readUInt16LE(offset + 6);
    if (optionalSize < 136 || sections > 96 || optional + optionalSize + sections * 40 > bytes.length) return;
    const rva = bytes.readUInt32LE(optional + 128);
    const size = bytes.readUInt32LE(optional + 132);
    if (!size || size > 16 * 1024 * 1024) return;
    function address(target: number, length: number) {
      for (let index = 0; index < sections; index++) {
        const section = optional + optionalSize + index * 40;
        const base = bytes.readUInt32LE(section + 12);
        const bound = bytes.readUInt32LE(section + 16);
        const raw = bytes.readUInt32LE(section + 20);
        const displacement = target - base;
        if (displacement >= 0 && displacement + length <= bound && raw + displacement + length <= bytes.length) return raw + displacement;
      }
      throw new Error('pin_unavailable');
    }
    const root = address(rva, size);
    const entries = (relative: number) => {
      if (relative + 16 > size) throw new Error('pin_unavailable');
      const at = root + relative;
      const count = bytes.readUInt16LE(at + 12) + bytes.readUInt16LE(at + 14);
      if (count > 1024 || relative + 16 + count * 8 > size) throw new Error('pin_unavailable');
      return Array.from({ length: count }, (_, index) => {
        const entry = at + 16 + index * 8;
        const target = bytes.readUInt32LE(entry + 4);
        return { id: bytes.readUInt32LE(entry), directory: target >= 0x80000000, offset: target & 0x7fffffff };
      });
    };
    const type = entries(0).find(entry => entry.id === 16 && entry.directory);
    if (!type) return;
    const versions = new Set<string>();
    for (const name of entries(type.offset).filter(entry => entry.directory)) {
      for (const entry of entries(name.offset).filter(entry => !entry.directory)) {
        if (entry.offset + 16 > size) throw new Error('pin_unavailable');
        const length = bytes.readUInt32LE(root + entry.offset + 4);
        const start = address(bytes.readUInt32LE(root + entry.offset), length);
        if (length < 92 || length > 65536 || bytes.toString('utf16le', start + 6, start + 36) !== 'VS_VERSION_INFO' ||
            bytes.readUInt32LE(start + 40) !== 0xfeef04bd) continue;
        const ms = bytes.readUInt32LE(start + 56);
        const ls = bytes.readUInt32LE(start + 60);
        if (!ms && !ls || ls & 0xffff) continue;
        versions.add([ms >>> 16, ms & 0xffff, ls >>> 16].join('.'));
      }
    }
    if (versions.size === 1) return versions.values().next().value;
  } catch { /* The binary has no usable version resource. */ }
}

function geminiVersion(bytes: Buffer) {
  const tar = gunzipSync(bytes, { maxOutputLength: 160 * 1024 * 1024 });
  let version: unknown;
  for (let offset = 0; offset + 512 <= tar.length;) {
    const name = tar.toString('utf8', offset, offset + 100).split('\0', 1)[0];
    if (!name) break;
    const sizeText = tar.toString('ascii', offset + 124, offset + 136).split('\0', 1)[0].trim();
    if (!/^[0-7]{1,11}$/.test(sizeText)) throw new Error('pin_unavailable');
    const size = Number.parseInt(sizeText, 8);
    const start = offset + 512;
    if (size > tar.length - start) throw new Error('pin_unavailable');
    if (name === 'package/package.json') {
      if (version !== undefined || size > 128 * 1024 || ![0, 48].includes(tar[offset + 156])) throw new Error('pin_unavailable');
      const metadata = JSON.parse(tar.toString('utf8', start, start + size));
      if (metadata.name !== '@google/gemini-cli' || !validCliVersion('gemini_cli', metadata.version)) throw new Error('pin_unavailable');
      version = metadata.version;
    }
    offset = start + Math.ceil(size / 512) * 512;
  }
  return version;
}

function quote(value: string) {
  if (/\p{Cc}/u.test(value)) throw new Error('pin_unavailable');
  return "'" + value.replaceAll("'", "''") + "'";
}

export function helperSetupCommand(provider: Provider, scriptPath: string, dataRoot: string,
  sourcePath: string, confirmedVersion?: string, nodePath?: string, expectedScriptDigest?: string) {
  const input = chosenFile(sourcePath, provider === 'cursor_agent' ? '.zip' : provider === 'gemini_cli' ? '.tgz' : '.exe', 192 * 1024 * 1024);
  const script = chosenFile(scriptPath, '.ps1', 128 * 1024);
  if (!expectedScriptDigest || script.digest !== expectedScriptDigest) throw new Error('pin_unavailable');
  plainPath(dataRoot);
  let version: unknown = confirmedVersion;
  const providerNames = { codex_cli: 'Codex', claude_code: 'Claude', cursor_agent: 'Cursor', gemini_cli: 'Gemini' } as const;
  const prefix = providerNames[provider];
  const variable = prefix.toLowerCase();
  const vars: Record<string, string> = { oepSetupScript: script.path, oepDataRoot: resolve(dataRoot) };
  const fileName = provider === 'cursor_agent' ? 'cursorZip' : provider === 'gemini_cli' ? 'geminiTgz' : variable + 'Exe';
  let extra = '';
  if (provider === 'gemini_cli') {
    if (!nodePath) throw new Error('missing_source');
    const node = chosenFile(nodePath, '.exe', 128 * 1024 * 1024);
    const offset = peOffset(node.data);
    if (!offset || !peVersion(node.data, offset) || basename(node.path).toLowerCase() !== 'node.exe') throw new Error('pin_unavailable');
    version = geminiVersion(input.data);
    vars.geminiNode = node.path;
    vars.geminiNodeSha256 = node.digest;
    extra = ' -GeminiNodeExe $geminiNode -GeminiNodeSha256 $geminiNodeSha256';
  } else if (provider === 'cursor_agent') {
    const required = new Set(['dist-package/node.exe', 'dist-package/index.js']);
    const found = unzipSync(input.data, { filter: entry => {
      if (!entry.name.startsWith('dist-package/') || entry.name.includes('..') || entry.name.includes('\\')) throw new Error('pin_unavailable');
      required.delete(entry.name);
      return /^(?:dist-package\/)(?:version|package)\.json$/.test(entry.name) && entry.originalSize < 8192;
    } });
    if (required.size) throw new Error('pin_unavailable');
    const versions = new Set(Object.values(found).map(entry => JSON.parse(Buffer.from(entry).toString('utf8')).version)
      .filter(value => validCliVersion(provider, value)));
    if (versions.size !== 1) throw new Error('pin_unavailable');
    version = versions.values().next().value;
    if (confirmedVersion && version !== confirmedVersion) throw new Error('pin_unavailable');
  } else {
    const offset = peOffset(input.data);
    if (!offset) throw new Error('pin_unavailable');
    const embedded = peVersion(input.data, offset);
    if (embedded && confirmedVersion && embedded !== confirmedVersion) throw new Error('pin_unavailable');
    version = embedded ?? confirmedVersion;
  }
  if (!validCliVersion(provider, version)) throw new Error('pin_unavailable');
  vars[fileName] = input.path;
  vars[variable + 'Version'] = version;
  vars[variable + 'Sha256'] = input.digest;
  return Object.entries(vars).map(([name, value]) => '$' + name + ' = ' + quote(value)).join('\n') +
    '\n& $oepSetupScript -DataRoot $oepDataRoot -' + prefix + (fileName.endsWith('Exe') ? 'Exe' : 'Package') + ' $' + fileName +
    ' -' + prefix + 'Version $' + variable + 'Version -' + prefix + 'Sha256 $' + variable + 'Sha256' + extra;
}
