#!/usr/bin/env node
// oep-app: the Application SDK that ships inside OEP (owner decision 2026-12-09, DECISIONS "Bundle the Application SDK").
// It validates and packs with OEP's own Application parser, so a package that passes here is one this OEP installs.
//
// Layouts:
// - installed OEP: <release>/sdk/oep-app.mjs (this file bundled), <release>/sdk/templates/<name>, <release>/sdk/bin/oep-app.cmd
// - source checkout: apps/app-sdk/src/cli.ts, apps/app-sdk/templates/<name>, apps/app-sdk/bin/oep-app.cmd
import { cpSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export interface CliIO { out: (line: string) => void; err: (line: string) => void }

export interface SdkLocation {
  /** The SDK folder: <release>/sdk, or apps/app-sdk in a source checkout. Read-only. */
  sdk: string;
  /** The OEP release (or checkout) the SDK belongs to. */
  release: string;
  templates: string;
  /**
   * The folder nothing may be written into. Installed by the desktop installer (`<install root>\<version>`, with
   * current.json in the install root): the whole install root, so the current version, the other versions and the
   * install root itself. An unpacked release elsewhere (the bundled ZIP): that release. A source checkout: the SDK folder.
   */
  protectedRoot: string;
  packaged: boolean;
}

export function sdkLocation(file = fileURLToPath(import.meta.url)): SdkLocation {
  const here = dirname(file);
  const packaged = basename(here) !== 'src';
  const sdk = packaged ? here : dirname(here);
  const release = packaged ? dirname(sdk) : resolve(sdk, '..', '..');
  const installRoot = dirname(release);
  const versioned = packaged && (/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(basename(release)) ||
    existsSync(join(installRoot, 'current.json')));
  return { sdk, release, templates: join(sdk, 'templates'),
    protectedRoot: !packaged ? sdk : versioned && installRoot !== release ? installRoot : release, packaged };
}

const version = process.env.OEP_APP_SDK_BUILD || 'source checkout';

const usage = `Usage:
  oep-app info
  oep-app new <template> <folder>
  oep-app validate <folder>
  oep-app pack <folder> [output.oepapp]
  oep-app preview <folder> [--port <number>] [--page <page id>]

info      shows the SDK version, the manifest formats this OEP accepts, the templates and where the SDK is.
new       copies a template (hello, or page-ui for a page with its own code) into a new folder under the current folder.
validate  checks the folder with the OEP Application parser and builds the package in memory.
pack      writes an unsigned development package. Default: dist/<id>-<version>-unsigned-dev.oepapp under the
          current folder. An existing file is never overwritten.
preview   serves a page with its own code (a ui entry) on http://127.0.0.1 inside a fake OEP host: OEP's page rules,
          answers from preview/fixtures/<method>.json, language and theme switches. Reload the browser page to see
          changes; Ctrl+C stops it. To try it in OEP itself, pack the folder and install the package.
Folders are relative to the current folder (your project). Nothing is written into the OEP installation.`;

function within(path: string, root: string) {
  const suffix = relative(root, path);
  return suffix === '' || (!isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith('..\\') && !suffix.startsWith('../'));
}

function templateNames(location: SdkLocation) {
  try {
    return readdirSync(location.templates, { withFileTypes: true }).filter(entry => entry.isDirectory())
      .map(entry => entry.name).sort();
  } catch { return []; }
}

function describe(error: unknown) {
  const code = (error as { code?: unknown })?.code;
  const message = error instanceof Error && error.message ? error.message : 'Check the manifest and payload.';
  return (typeof code === 'string' && !message.includes(code) ? code + ': ' : '') + message;
}

/**
 * OEP's file checks on Windows run the release's Python probe (workers/files/windows_probe.py) and read release files
 * through OEP_REPO_ROOT. They are set before the parser loads, so the SDK works from any project folder.
 */
function prepareRelease(location: SdkLocation) {
  process.env.OEP_REPO_ROOT = location.release;
  const python = join(location.release, 'vendor', 'python', 'python.exe');
  if (existsSync(python)) process.env.OEP_PYTHON = python;
}

export async function run(args: readonly string[], io: CliIO = { out: console.log, err: console.error },
  location = sdkLocation(), cwd = process.cwd()): Promise<number> {
  const [command, first, second, ...extra] = args;
  prepareRelease(location);
  if (command === 'info' && first === undefined) {
    const { manifestFormats } = await import('../../adapter/src/plugins/package.ts');
    const names = templateNames(location);
    io.out(`OEP Application SDK ${version}${location.packaged ? ' (bundled with OEP)' : ''}`);
    io.out(`Manifest formats: ${manifestFormats.join(', ')} (use ${manifestFormats[0]} for new Applications)`);
    io.out('Package file: .oepapp (unsigned development package)');
    io.out(`SDK folder (read-only): ${location.sdk}`);
    io.out(`Templates: ${names.length ? names.map(name => name + ' (' + join(location.templates, name) + ')').join(', ') : 'none'}`);
    io.out('Next: oep-app new hello <folder> (or page-ui), then oep-app validate <folder> and oep-app pack <folder>.');
    return 0;
  }
  if (command === 'new' && first && second && !extra.length) {
    const names = templateNames(location);
    if (!names.includes(first)) {
      io.err(`Unknown template "${first}". Templates: ${names.join(', ') || 'none'}`);
      return 1;
    }
    const target = resolve(cwd, second);
    if (within(target, location.protectedRoot)) {
      io.err(`${target} is inside the OEP installation. Choose a folder in your project.`);
      return 1;
    }
    if (existsSync(target) && (!statSync(target).isDirectory() || readdirSync(target).length)) {
      io.err(`${target} already exists and is not empty. Choose a new folder name.`);
      return 1;
    }
    try {
      cpSync(join(location.templates, first), target, { recursive: true, errorOnExist: true, force: false });
    } catch (error) {
      io.err(`Cannot copy the template to ${target}: ${describe(error)}`);
      return 1;
    }
    io.out(`Copied template ${first} to ${target}`);
    io.out('Edit manifest.json (id, name, version) and payload/, then run oep-app validate and oep-app pack on the folder.');
    return 0;
  }
  if (command === 'preview' && first) {
    const options = args.slice(2);
    let port = 0;
    let pageId: string | undefined;
    for (let index = 0; index < options.length; index += 2) {
      const [flag, value] = [options[index], options[index + 1]];
      if (flag === '--port' && value && /^\d{1,5}$/.test(value) && Number(value) <= 65535) port = Number(value);
      else if (flag === '--page' && value) pageId = value;
      else { io.err(usage); return 2; }
    }
    const { startPreview } = await import('./preview.ts');
    let preview: Awaited<ReturnType<typeof startPreview>>;
    try { preview = await startPreview(resolve(cwd, first), location, { port, pageId }); } catch (error) {
      io.err(`${first}: ${describe(error)}`);
      return 1;
    }
    io.out(`Preview: ${preview.url}`);
    io.out('Open it in a browser. Reload it after a change; Ctrl+C stops the preview.');
    await new Promise<void>(done => {
      const stop = () => { void preview.close().then(done); };
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
    });
    return 0;
  }
  const packing = command === 'pack';
  if ((command !== 'validate' && !packing) || !first || extra.length || (!packing && second !== undefined) ||
    (second !== undefined && !/\.oep(?:app|plugin)$/i.test(second))) {
    io.err(usage);
    return 2;
  }
  const { packPlugin } = await import('./pack.ts');
  const source = resolve(cwd, first);
  let verified: ReturnType<typeof packPlugin>;
  try { verified = packPlugin(source); } catch (error) {
    io.err(`${first}: ${describe(error)}`);
    return 1;
  }
  const { manifest, digest, bytes } = verified;
  if (!packing) {
    io.out(`Valid: ${manifest.id} ${manifest.version} (${manifest.format}), ${manifest.files.length} payload files, ` +
      `${manifest.events.length} events. SHA-256 ${digest}`);
    const { operations, dataScope, modelBroker, sourceBroker } = manifest.permissions;
    io.out(`Permissions: operations [${operations.join(', ')}], data ${dataScope}, model ${modelBroker}, sources ${sourceBroker}`);
    for (const { type, importance, handler } of manifest.events) io.out(`Event ${type} (${importance}) -> ${handler.kind}`);
    if (verified.ui) {
      io.out(`Page UI: ${verified.ui.pages} page(s), ${verified.ui.files} files, ${verified.ui.bytes} bytes, bridge ${verified.ui.bridge}`);
      for (const warning of verified.ui.warnings) io.out('Warning: ' + warning);
    }
    return 0;
  }
  const target = resolve(cwd, second ?? join('dist', `${manifest.id}-${manifest.version}-unsigned-dev.oepapp`));
  if (within(target, location.protectedRoot)) {
    io.err(`${target} is inside the OEP installation. Write the package into your project folder.`);
    return 1;
  }
  try {
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bytes, { flag: 'wx' });
  } catch (error) {
    io.err((error as NodeJS.ErrnoException).code === 'EEXIST'
      ? `${target} already exists. Raise the version in manifest.json or choose another output file.` : `Cannot write ${target}`);
    return 1;
  }
  io.out(`Packed ${manifest.id} ${manifest.version}. SHA-256 ${digest}`);
  io.out(`Unsigned development package: ${target}`);
  io.out('Install it in OEP: 能力 → 應用程式 → 從檔案安裝 (Capabilities → Applications → Install from file).');
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = await run(process.argv.slice(2));
}
