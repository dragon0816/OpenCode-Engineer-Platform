// Per-project Python environments for the builder sandbox (design OEP_AGENT_CAPABILITY_BUILDER A.4).
// The embeddable runtime has no venv or pip, so an environment is a host-managed folder of unpacked wheels plus a lock
// file, layered over OEP's bundled Python and the bundled data-analysis pack. No package code runs at install time.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { unzipSync } from 'fflate';
import { atRepo } from '../../../launcher/src/paths.ts';
import { HttpError } from '../http/errors.ts';
import { checkDirectory } from './workspace.ts';

export const wheelLimit = 64 * 1024 * 1024;
const expandedLimit = 384 * 1024 * 1024;
const maxEntries = 30_000;
const maxPackages = 32;
const envPattern = /^[a-f\d]{32}$/;
const sha256Pattern = /^[a-f\d]{64}$/;
const decoder = new TextDecoder('utf-8', { fatal: true });

export type LockEntry = { name: string; version: string; sha256: string; license: string; source: 'owner-import' | 'mirror';
  file: string; approvedAt: number };
type Lock = { format: 1; env: string; packages: LockEntry[] };
type Meta = { format: 1; id: string; agent: string; project: string; createdAt: number; base: string };

// Same categories as scripts/release/compliance.mjs. Owner-imported packages are installed locally, not redistributed,
// so permissive and weak-copyleft licenses are accepted; strong copyleft, custom and unknown licenses are rejected.
const permissive = new Set(['MIT', 'ISC', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'PSF-2.0', 'Python-2.0', 'Python-2.0.1',
  '0BSD', 'MIT-0', 'Zlib', 'CC0-1.0', 'Unlicense', 'HPND', 'BSL-1.0']);
const weakCopyleft = new Set(['MPL-2.0', 'LGPL-2.1-only', 'LGPL-2.1-or-later', 'LGPL-3.0-only', 'LGPL-3.0-or-later']);
const classifierLicenses: [RegExp, string][] = [
  [/:: MIT License$/, 'MIT'], [/:: BSD License$/, 'BSD-3-Clause'], [/:: Apache Software License$/, 'Apache-2.0'],
  [/:: ISC License/, 'ISC'], [/:: Python Software Foundation License$/, 'PSF-2.0'],
  [/:: Mozilla Public License 2\.0/, 'MPL-2.0'], [/:: The Unlicense/, 'Unlicense'], [/:: zlib\/libpng License$/, 'Zlib'],
];

export function licenseAllowed(expression: string) {
  const parts = expression.replace(/[()]/g, ' ').split(/\s+(?:AND|OR)\s+/).map(part => part.trim()).filter(Boolean);
  return parts.length > 0 && parts.every(part => permissive.has(part) || weakCopyleft.has(part));
}

export function normalizeName(name: string) {
  return name.toLowerCase().replace(/[-_.]+/g, '-');
}

function metadataFields(text: string) {
  const header = text.split(/\r?\n\r?\n/)[0];
  const fields = new Map<string, string[]>();
  for (const line of header.split(/\r?\n/)) {
    const match = /^([A-Za-z-]+):\s?(.*)$/.exec(line);
    if (!match) continue;
    const key = match[1].toLowerCase();
    fields.set(key, [...fields.get(key) ?? [], match[2].trim()]);
  }
  return fields;
}

export function wheelLicense(fields: Map<string, string[]>) {
  const expression = fields.get('license-expression')?.[0];
  if (expression) return expression;
  const fromClassifiers = [...new Set((fields.get('classifier') ?? []).flatMap(value =>
    classifierLicenses.filter(([pattern]) => pattern.test(value)).map(([, id]) => id)))];
  if (fromClassifiers.length) return fromClassifiers.join(' AND ');
  const declared = fields.get('license')?.[0] ?? '';
  return /^[A-Za-z0-9.+-]+(?: (?:AND|OR) [A-Za-z0-9.+-]+)*$/.test(declared) ? declared : 'UNKNOWN';
}

const wheelName = /^([A-Za-z0-9][A-Za-z0-9_.]*)-([A-Za-z0-9_.!+]+)(?:-\d[A-Za-z0-9_.]*)?-([a-z0-9_.]+)-([a-z0-9_.]+)-([a-z0-9_.]+)\.whl$/;

function compatibleTags(python: string, abi: string, platform: string) {
  const pythons = python.split('.');
  const abis = abi.split('.');
  const platforms = platform.split('.');
  return pythons.some(tag => ['py3', 'py312', 'cp312'].includes(tag) || /^cp3(?:[2-9]|1[0-2])$/.test(tag) && abis.includes('abi3')) &&
    abis.some(tag => ['none', 'abi3', 'cp312'].includes(tag)) && platforms.some(tag => ['any', 'win_amd64'].includes(tag));
}

/** Verifies a wheel without running any of its code. Returns the unpacked files and its lock entry fields. */
export function inspectWheel(filename: string, bytes: Uint8Array, expectedSha256: string) {
  const reject = (code: string) => new HttpError(422, 'python-wheel-invalid', { reason: code });
  if (!sha256Pattern.test(expectedSha256)) throw reject('hash-required');
  if (bytes.length < 22 || bytes.length > wheelLimit) throw reject('size');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (sha256 !== expectedSha256) throw reject('hash-mismatch');
  const parsed = wheelName.exec(filename);
  if (!parsed || filename.length > 200) throw reject('name');
  const [, distribution, version, python, abi, platform] = parsed;
  if (!compatibleTags(python, abi, platform)) throw reject('platform');
  let total = 0;
  const seen = new Set<string>();
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, { filter({ name, originalSize }) {
      total += originalSize;
      const path = name.endsWith('/') ? name.slice(0, -1) : name;
      const key = path.toLowerCase();
      if (!path || seen.has(key) || seen.size >= maxEntries || total > expandedLimit || path.includes('\\') ||
          path.startsWith('/') || /^[a-z]:/i.test(path) || path.split('/').some(part => !part || part === '.' || part === '..' ||
            /[<>:"|?*\p{Cc}]/u.test(part) || ['__proto__', 'prototype', 'constructor'].includes(part))) throw new Error('layout');
      seen.add(key);
      return !name.endsWith('/');
    } });
  } catch { throw reject('layout'); }
  const names = Object.keys(files);
  if (names.some(name => /\.pth$/i.test(name))) throw reject('pth');
  if (names.some(name => /\.data\//i.test(name.split('/')[0] + '/'))) throw reject('data-layout');
  if (names.some(name => /^(?:sitecustomize|usercustomize)\.py$/i.test(name))) throw reject('startup-hook');
  const infos = [...new Set(names.map(name => name.split('/')[0]).filter(top => top.endsWith('.dist-info')))];
  const normalized = normalizeName(distribution);
  if (infos.length !== 1 || normalizeName(infos[0].replace(/-[^-]+\.dist-info$/, '')) !== normalized) throw reject('metadata');
  let fields: Map<string, string[]>;
  try { fields = metadataFields(decoder.decode(files[infos[0] + '/METADATA'])); }
  catch { throw reject('metadata'); }
  const name = fields.get('name')?.[0] ?? '';
  const declaredVersion = fields.get('version')?.[0] ?? '';
  if (normalizeName(name) !== normalized || declaredVersion !== version) throw reject('metadata');
  if (!files[infos[0] + '/WHEEL'] || !files[infos[0] + '/RECORD']) throw reject('metadata');
  const license = wheelLicense(fields);
  if (!licenseAllowed(license)) throw reject('license');
  return { name: normalized, version, sha256, license, files };
}

export function defaultDataPack() {
  return process.env.OEP_PYTHON_DATA_PACK || atRepo('vendor/python-data/site-packages');
}

/** The bundled data-analysis pack: a folder of unpacked, hash-pinned wheels with an oep-data-pack.json manifest. */
export function dataPackInfo(folder = defaultDataPack()) {
  try {
    const manifest = JSON.parse(readFileSync(join(folder, 'oep-data-pack.json'), 'utf8')) as
      { format: number; packages: { name: string; version: string; sha256: string; license: string }[] };
    if (manifest.format !== 1 || !Array.isArray(manifest.packages)) return { available: false as const, packages: [] };
    checkDirectory(folder);
    return { available: true as const, folder, packages: manifest.packages.map(({ name, version, license }) => ({ name, version, license })) };
  } catch { return { available: false as const, packages: [] }; }
}

export class PythonEnvironments {
  private readonly root: string;
  private readonly dataPack: string;
  private readonly settingsFile: string;

  constructor(dataRoot: string, dataPack = defaultDataPack()) {
    this.root = join(dataRoot, 'python-envs');
    this.dataPack = dataPack;
    this.settingsFile = join(this.root, 'settings.json');
  }

  static id(agent: string, project: string) {
    return createHash('sha256').update(`oep-python-env\0${agent}\0${project}`).digest('hex').slice(0, 32);
  }

  private directory(id: string) {
    if (!envPattern.test(id)) throw new HttpError(404, 'python-env-missing');
    return join(this.root, id);
  }

  /** Creates the project's environment on first use, from OEP's bundled Python. */
  ensure(agent: string, project: string) {
    const id = PythonEnvironments.id(agent, project);
    const directory = this.directory(id);
    mkdirSync(join(directory, 'packages'), { recursive: true });
    mkdirSync(join(directory, 'workspace'), { recursive: true });
    checkDirectory(directory);
    if (!existsSync(join(directory, 'env.json'))) {
      const meta: Meta = { format: 1, id, agent, project, createdAt: Date.now(), base: 'cpython-3.12-embeddable' };
      this.writeJson(join(directory, 'env.json'), meta);
      this.writeJson(join(directory, 'oep-env.lock.json'), { format: 1, env: id, packages: [] } satisfies Lock);
    }
    return { id, directory, workspace: join(directory, 'workspace') };
  }

  /** An environment that already exists (sandbox runs and output reads never create one). */
  ensureExisting(id: string) {
    const { agent, project } = this.meta(id);
    return this.ensure(agent, project);
  }

  private writeJson(path: string, value: unknown) {
    const temporary = path + '.tmp';
    writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n');
    renameSync(temporary, path);
  }

  private meta(id: string) {
    try {
      const meta = JSON.parse(readFileSync(join(this.directory(id), 'env.json'), 'utf8')) as Meta;
      if (meta.format !== 1 || meta.id !== id) throw new Error('Invalid environment');
      return meta;
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(404, 'python-env-missing');
    }
  }

  lock(id: string): Lock {
    this.meta(id);
    const lock = JSON.parse(readFileSync(join(this.directory(id), 'oep-env.lock.json'), 'utf8')) as Lock;
    if (lock.format !== 1 || lock.env !== id || !Array.isArray(lock.packages)) throw new HttpError(409, 'python-env-invalid');
    return lock;
  }

  list() {
    if (!existsSync(this.root)) return [];
    checkDirectory(this.root);
    return readdirSync(this.root, { withFileTypes: true }).filter(entry => entry.isDirectory() && envPattern.test(entry.name))
      .flatMap(entry => { try { return [this.describe(entry.name)]; } catch { return []; } });
  }

  describe(id: string) {
    const { agent, project, createdAt, base } = this.meta(id);
    return { id, agent, project, createdAt, base, packages: this.lock(id).packages, dataPack: dataPackInfo(this.dataPack),
      mirror: this.mirror() };
  }

  /** Owner-only: install a wheel the owner selected on the local screen, pinned by the SHA-256 the owner entered. */
  importWheel(id: string, filename: string, bytes: Uint8Array, expectedSha256: string, now = Date.now()) {
    return this.installWheel(id, filename, bytes, expectedSha256, 'owner-import', now);
  }

  private installWheel(id: string, filename: string, bytes: Uint8Array, expectedSha256: string, source: LockEntry['source'], now = Date.now()) {
    const lock = this.lock(id);
    const wheel = inspectWheel(filename, bytes, expectedSha256);
    const others = lock.packages.filter(entry => entry.name !== wheel.name);
    if (others.length >= maxPackages) throw new HttpError(409, 'python-env-full');
    const directory = this.directory(id);
    const target = join(directory, 'packages', wheel.name);
    const staging = join(directory, 'packages', '.staging-' + wheel.sha256.slice(0, 16));
    rmSync(staging, { recursive: true, force: true });
    try {
      for (const [path, data] of Object.entries(wheel.files)) {
        const destination = join(staging, ...path.split('/'));
        mkdirSync(join(destination, '..'), { recursive: true });
        writeFileSync(destination, data, { flag: 'wx' });
      }
      rmSync(target, { recursive: true, force: true });
      renameSync(staging, target);
    } finally { rmSync(staging, { recursive: true, force: true }); }
    const entry: LockEntry = { name: wheel.name, version: wheel.version, sha256: wheel.sha256, license: wheel.license,
      source, file: filename, approvedAt: now };
    this.writeJson(join(directory, 'oep-env.lock.json'), { ...lock, packages: [...others, entry].sort((a, b) => a.name.localeCompare(b.name)) });
    return entry;
  }

  removePackage(id: string, name: string) {
    const lock = this.lock(id);
    const normalized = normalizeName(name);
    if (!lock.packages.some(entry => entry.name === normalized)) throw new HttpError(404, 'python-package-missing');
    rmSync(join(this.directory(id), 'packages', normalized), { recursive: true, force: true });
    this.writeJson(join(this.directory(id), 'oep-env.lock.json'), { ...lock, packages: lock.packages.filter(entry => entry.name !== normalized) });
  }

  /** Library folders for a sandbox run, in search order: locked project packages, then the bundled data pack. */
  libraries(id: string, withDataPack = true) {
    const directory = this.directory(id);
    const packages = this.lock(id).packages.map(entry => join(directory, 'packages', entry.name)).filter(path => existsSync(path));
    const pack = dataPackInfo(this.dataPack);
    return [...packages, ...pack.available && withDataPack ? [pack.folder] : []];
  }

  /** Internal package mirror set by the owner for main-process wheel downloads. */
  mirror() {
    try {
      const value = JSON.parse(readFileSync(this.settingsFile, 'utf8')) as { mirror?: unknown };
      const url = mirrorUrl(value.mirror);
      return { url: url ? String(value.mirror) : null, available: Boolean(url) };
    } catch { return { url: null, available: false }; }
  }

  saveMirror(url: unknown) {
    if (url !== null && !mirrorUrl(url)) throw new HttpError(400, 'python-mirror-invalid');
    mkdirSync(this.root, { recursive: true });
    this.writeJson(this.settingsFile, { mirror: url });
    return this.mirror();
  }

  async installFromMirror(id: string, path: unknown, expectedSha256: unknown, signal: AbortSignal, download = fetch) {
    const unavailable = () => new HttpError(409, 'python-mirror-unavailable');
    const mirror = this.mirror().url;
    const base = mirrorUrl(mirror);
    if (!base) throw unavailable();
    this.meta(id);
    const pin = typeof expectedSha256 === 'string' ? expectedSha256.toLowerCase() : '';
    if (typeof path !== 'string' || path.length > 1024 || !path.split('/').every(segment => /^[\w+-][\w.+!-]*$/.test(segment)) ||
        !sha256Pattern.test(pin)) {
      throw new HttpError(422, 'python-wheel-invalid', { reason: 'pin' });
    }
    const filename = path.split('/').at(-1)!;
    if (!wheelName.test(filename)) throw new HttpError(422, 'python-wheel-invalid', { reason: 'filename' });
    base.pathname = base.pathname.replace(/\/?$/, '/');
    const url = new URL(path, base);
    if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) throw unavailable();
    let bytes: Buffer;
    try {
      const response = await download(url, { signal, redirect: 'error', credentials: 'omit' });
      const length = Number(response.headers.get('content-length'));
      if (!response.ok || !response.body || length > wheelLimit) {
        await response.body?.cancel();
        throw unavailable();
      }
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.length;
          if (size > wheelLimit) {
            await reader.cancel();
            throw unavailable();
          }
          chunks.push(value);
        }
      } finally { reader.releaseLock(); }
      bytes = Buffer.concat(chunks, size);
    } catch {
      signal.throwIfAborted();
      throw unavailable();
    }
    signal.throwIfAborted();
    if (this.mirror().url !== mirror) throw unavailable();
    return this.installWheel(id, filename, bytes, pin, 'mirror');
  }
}

function mirrorUrl(value: unknown) {
  if (typeof value !== 'string' || value.length > 2048 || /[\\\s?#]/.test(value)) return;
  const url = URL.parse(value);
  if (url?.protocol !== 'https:' || url.username || url.password ||
      /(?:^|\.)(?:pypi\.org|pypi\.python\.org|pythonhosted\.org)\.?$/i.test(url.hostname)) return;
  return url;
}
