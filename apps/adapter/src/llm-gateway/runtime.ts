// The built-in gateway's own Python environment ("runtime"), built at install time from OEP's bundled
// embeddable Python plus the hash-pinned LiteLLM wheels the desktop release carries offline in
// vendor/llm-gateway (DECISIONS 2026-11-30 "Ship the built-in gateway's wheels inside the desktop release").
// The embeddable Python cannot create a venv, so the runtime is a private copy: python.exe and the standard
// library, Lib/site-packages with the unpacked wheels, and the oep_gateway package with its bootstrap. It lives in
// the gateway home, so the gateway keeps running across OEP upgrades.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { copyFile, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { unzipSync } from 'fflate';
import { releaseHelper } from '../runs/windows-release-helper.ts';

export const gatewayVendor = join('vendor', 'llm-gateway');
export const gatewayWheelList = 'wheels.json';
export const gatewayPackageFiles = ['__init__.py', 'cli.py', 'config.py', 'control.py', 'launcher.py', 'patch.py',
  'secrets_file.py', 'state.py', 'token_refresh.py', 'negotiate.py', 'system_proxy.py', 'refresh-token.ps1', 'register-logon.ps1'];

/** Setup intentionally stops the gateway while replacing its runtime. Suppress recovery during that window. */
export async function withGatewaySetup<T>(home: string, prepare: () => Promise<T>) {
  await mkdir(home, { recursive: true });
  const marker = join(home, `setup-active-${process.pid}.marker`);
  await writeFile(marker, '');
  try { return await prepare(); }
  finally { await rm(marker, { force: true }).catch(() => {}); }
}

export function gatewaySetupInProgress(home: string) {
  try {
    return readdirSync(home).some(name => {
      const pid = /^setup-active-([1-9][0-9]{0,9})\.marker$/.exec(name)?.[1];
      if (!pid) return false;
      try { process.kill(Number(pid), 0); return true; }
      catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
    });
  } catch { return false; }
}
/** Windows MAX_PATH without long-path support: the pinned wheels' deepest file is 128 characters below site-packages. */
const maxPath = 259;

export type GatewayWheel = { name: string; version: string; filename: string; sha256: string; license: string };
export type GatewayWheelList = { format: 1; litellm: string; wheels: GatewayWheel[] };

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

export function parseWheelList(value: unknown): GatewayWheelList | undefined {
  const list = value as Partial<GatewayWheelList> | null;
  if (!list || list.format !== 1 || typeof list.litellm !== 'string' || !Array.isArray(list.wheels) || !list.wheels.length) return;
  const names = new Set<string>();
  for (const wheel of list.wheels) {
    if (!wheel || typeof wheel.name !== 'string' || typeof wheel.version !== 'string' || typeof wheel.license !== 'string' ||
        typeof wheel.filename !== 'string' || !/^[A-Za-z0-9_.+-]+\.whl$/.test(wheel.filename) ||
        typeof wheel.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(wheel.sha256) || names.has(wheel.name.toLowerCase())) return;
    names.add(wheel.name.toLowerCase());
  }
  return list as GatewayWheelList;
}

/**
 * Where a wheel member goes below site-packages, or undefined when it is skipped: folders, and the scripts, data and
 * headers parts of `<name>.data/` (console scripts are not used). purelib and platlib parts go to site-packages.
 * Absolute, drive-relative, backslash and parent-folder names are refused.
 */
export function wheelMemberPath(name: string) {
  if (name.endsWith('/')) return;
  const parts = name.split('/');
  if (parts.some(part => !part || part === '.' || part === '..' || /[\\:\u0000-\u001f]/.test(part))) {
    throw new Error('Unsupported wheel layout');
  }
  if (parts[0].endsWith('.data')) {
    if (parts[1] !== 'purelib' && parts[1] !== 'platlib') return;
    if (parts.length < 3) return;
    return parts.slice(2).join('/');
  }
  return name;
}

/** Where a runtime install stopped. Setup logs these words and a release-relative file name, never a user path. */
export type RuntimeFailureStep = 'wheel-list' | 'python' | 'wheel' | 'package' | 'helper' | 'swap';

export class GatewayRuntimeError extends Error {
  readonly step: RuntimeFailureStep;
  readonly file: string;
  readonly code: string;
  constructor(step: RuntimeFailureStep, file: string, code: string, cause?: unknown) {
    super(cause instanceof Error ? cause.message : `Gateway runtime ${step} failed: ${code}`, { cause });
    this.step = step;
    this.file = file;
    this.code = code;
  }
}

/** `file` relative to `root` with forward slashes, or the bare file name when it lies elsewhere. */
const releaseName = (root: string, file: string) => {
  const name = relative(root, file);
  return (!name || name.startsWith('..') || /^[a-z]:/i.test(name) ? file.split(/[\\/]/).at(-1) ?? '' : name).replace(/\\/g, '/');
};
const failureCode = (error: unknown) => {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (typeof code === 'string' && /^E[A-Z]{2,15}$/.test(code)) return code;
  const message = error instanceof Error ? error.message : '';
  return /SHA-256/.test(message) ? 'sha256' : /path-too-long/.test(message) ? 'path-too-long'
    : /layout/.test(message) ? 'layout' : /integrity|manifest/.test(message) ? 'integrity' : 'failed';
};

/** Runs one install step and tags a failure with the step and the file it was working on. */
async function step<T>(name: RuntimeFailureStep, root: string, current: () => string, work: () => Promise<T>) {
  try { return await work(); }
  catch (error) {
    if (error instanceof GatewayRuntimeError) throw error;
    throw new GatewayRuntimeError(name, releaseName(root, current()), failureCode(error), error);
  }
}

async function copyTree(from: string, to: string, skip: (path: string) => boolean, visit: (path: string) => void = () => {}) {
  for (const entry of await readdir(from, { withFileTypes: true })) {
    const source = join(from, entry.name);
    visit(source);
    const target = join(to, entry.name);
    if (skip(source)) continue;
    if (entry.isDirectory()) {
      await mkdir(target, { recursive: true });
      await copyTree(source, target, skip, visit);
    } else if (entry.isFile()) {
      await mkdir(dirname(target), { recursive: true });
      await copyFile(source, target);
    }
  }
}

/** Copy beside the target, then rename over it, so a failed copy never leaves a partial file in the runtime. */
async function replaceFile(from: string, to: string) {
  const next = to + '.next';
  await copyFile(from, next);
  try { await rename(next, to); }
  catch (error) { await rm(next, { force: true }).catch(() => {}); throw error; }
}

/** Move `next` into `target`; the previous folder is restored if that fails and removed (best effort) if it works. */
async function swapFolder(next: string, target: string) {
  const previous = target + '.old';
  await rm(previous, { recursive: true, force: true });
  const existed = Boolean(await stat(target).catch(() => undefined));
  if (existed) await rename(target, previous);
  try { await rename(next, target); }
  catch (error) {
    if (existed) await rename(previous, target).catch(() => {});
    throw error;
  }
  if (existed) await rm(previous, { recursive: true, force: true }).catch(() => {});
}

async function copyPackage(source: string, target: string, swap: boolean) {
  const python = join(source, 'workers', 'python');
  let current = join(python, 'oep_gateway');
  const at = () => current;
  // A live runtime gets the package folder staged and swapped; a new runtime folder is written directly.
  const packageFolder = join(target, 'oep_gateway');
  const staging = swap ? packageFolder + '.new' : packageFolder;
  await step('package', source, at, async () => {
    if (swap) await rm(staging, { recursive: true, force: true });
    await mkdir(staging, { recursive: true });
    for (const name of gatewayPackageFiles) {
      current = join(python, 'oep_gateway', name);
      await copyFile(current, join(staging, name));
    }
    current = join(python, 'oep_gateway_run.py');
    await (swap ? replaceFile : copyFile)(current, join(target, 'oep_gateway_run.py'));
  });
  const executable = join(target, 'oep-system-proxy.exe');
  const checksum = join(target, 'oep-system-proxy.sha256');
  current = join(source, 'vendor', 'oep', 'oep-system-proxy.exe');
  const helper = await step('helper', source, at, async () => releaseHelper('oep-system-proxy.exe', source));
  if (swap) {
    current = packageFolder;
    await step('swap', target, at, async () => {
      try { await swapFolder(staging, packageFolder); }
      catch (error) { await rm(staging, { recursive: true, force: true }).catch(() => {}); throw error; }
    });
  }
  await step('helper', source, at, async () => {
    if (helper) {
      await (swap ? replaceFile : copyFile)(helper.path, executable);
      await writeFile(checksum, helper.sha256 + '\n', 'ascii');
    } else {
      await rm(executable, { force: true });
      await rm(checksum, { force: true });
    }
  });
}

export function runtimeAvailable(source: string) {
  return [join(source, 'vendor', 'python', 'python.exe'), join(source, gatewayVendor, gatewayWheelList),
    join(source, 'workers', 'python', 'oep_gateway_run.py')].every(path => existsSync(path));
}

export type RuntimeResult = 'installed' | 'current';

/** Whether `<home>/runtime` was built from a different wheel list than the release at `source` carries. */
export async function runtimeChanged(source: string, home: string) {
  const fingerprint = sha256(await readFile(join(source, gatewayVendor, gatewayWheelList)));
  try { return (JSON.parse(await readFile(join(home, 'runtime', 'runtime.json'), 'utf8')) as { wheels?: unknown }).wheels !== fingerprint; }
  catch { return true; }
}

/**
 * Builds `<home>/runtime` from the release at `source`. An unchanged wheel list only refreshes the package files.
 * A changed one is built beside the old runtime and swapped in; the caller stops a running gateway first.
 */
export async function installGatewayRuntime(source: string, home: string): Promise<RuntimeResult> {
  const target = join(home, 'runtime');
  const listFile = join(source, gatewayVendor, gatewayWheelList);
  const { list, listBytes } = await step('wheel-list', source, () => listFile, async () => {
    const listBytes = await readFile(listFile);
    const list = parseWheelList(JSON.parse(listBytes.toString('utf8')));
    if (!list) throw new Error('Gateway wheel list is invalid');
    return { list, listBytes };
  });
  const fingerprint = sha256(listBytes);
  let current: { wheels?: unknown } | undefined;
  try { current = JSON.parse(await readFile(join(target, 'runtime.json'), 'utf8')) as { wheels?: unknown }; }
  catch { /* No runtime yet, or an unreadable marker: build a new one. */ }
  if (current?.wheels === fingerprint && existsSync(join(target, 'python.exe'))) {
    await copyPackage(source, target, true);
    return 'current';
  }

  // Build beside the working runtime and swap at the end: a failure anywhere leaves the previous runtime in place.
  const building = target + '.new';
  let file = building;
  const at = () => file;
  try {
    await step('python', home, at, async () => {
      await rm(building, { recursive: true, force: true });
      await mkdir(building, { recursive: true });
    });
    const python = join(source, 'vendor', 'python');
    const bundledPackages = join(python, 'Lib', 'site-packages');
    await step('python', source, at, async () => {
      await copyTree(python, building, path => path === bundledPackages, path => { file = path; });
      for (const name of readdirSync(building).filter(entry => /\._pth$/i.test(entry))) {
        // The standard library zip and this folder (for the bootstrap); the bootstrap adds Lib/site-packages itself.
        file = join(python, name);
        await writeFile(join(building, name), name.replace(/\._pth$/i, '.zip') + '\r\n.\r\n');
      }
    });
    const packages = join(building, 'Lib', 'site-packages');
    for (const wheel of list.wheels) {
      file = join(source, gatewayVendor, 'wheels', wheel.filename);
      await step('wheel', source, at, async () => {
        const bytes = await readFile(file);
        if (sha256(bytes) !== wheel.sha256) throw new Error('Gateway wheel SHA-256 mismatch: ' + wheel.name);
        for (const [name, data] of Object.entries(unzipSync(bytes))) {
          const path = wheelMemberPath(name);
          if (!path) continue;
          const member = join(packages, ...path.split('/'));
          if (relative(packages, member).startsWith('..' + sep)) throw new Error('Unsupported wheel layout');
          if (join(target, 'Lib', 'site-packages', ...path.split('/')).length > maxPath) throw new Error('runtime-path-too-long');
          file = join(source, gatewayVendor, 'wheels', wheel.filename, ...path.split('/'));
          await mkdir(dirname(member), { recursive: true });
          await writeFile(member, data);
        }
      });
    }
    await copyPackage(source, building, false);
    file = join(building, 'runtime.json');
    await step('swap', home, at, async () => {
      await writeFile(file, JSON.stringify({ format: 1, wheels: fingerprint, litellm: list.litellm }, null, 2) + '\n');
      file = target;
      await swapFolder(building, target);
    });
  } catch (error) {
    await rm(building, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
  return 'installed';
}
