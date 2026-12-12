import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, parse } from 'node:path';
import { test } from 'node:test';
import { appSdkLocation, withAppSdkPath } from '../../apps/adapter/src/app-sdk.ts';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { verifyPackage } from '../../apps/adapter/src/plugins/package.ts';
import { resolveProgram } from '../../apps/adapter/src/runs/terminal-folder.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { appSdkFiles } from '../../scripts/release/app-sdk.mjs';
import { dataDirectory } from './test-data.ts';
import { webAPI } from './web-api.ts';

const tree = (root: string): string[] => readdirSync(root, { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name)).sort();

// Owner decision 2026-12-09: the Application SDK ships inside OEP, so an installed OEP builds an Application with no
// source checkout, no npm ci and no separate Node.js. This lays the SDK out exactly as the release writes it, next to a
// stand-in for OEP.exe, and runs it the way the agent terminal does: `oep-app` found on PATH, from a project folder,
// with no Node.js on PATH and no node_modules anywhere above the release.
test('the bundled Application SDK runs hello, validate and pack from a packaged layout and the package installs', {
  skip: process.platform !== 'win32', timeout: 180_000 }, async (t) => {
  const root = join(dataDirectory(), 'app-sdk');
  const release = join(root, 'OEP', '1.0.57');
  const project = join(root, 'project');
  mkdirSync(project, { recursive: true });
  for (const [path, bytes] of Object.entries(await appSdkFiles('1.0.57'))) {
    mkdirSync(dirname(join(release, path)), { recursive: true });
    writeFileSync(join(release, path), bytes);
  }
  // The release files the SDK uses besides sdk/: OEP's Windows file probe. OEP.exe runs scripts as Node in the desktop
  // app (ELECTRON_RUN_AS_NODE); this Node stands in for it.
  mkdirSync(join(release, 'workers', 'files'), { recursive: true });
  copyFileSync('workers/files/windows_probe.py', join(release, 'workers', 'files', 'windows_probe.py'));
  copyFileSync(process.execPath, join(release, 'OEP.exe'));
  for (let folder = release; folder !== parse(folder).root; folder = dirname(folder)) {
    assert.ok(!existsSync(join(folder, 'node_modules')), 'no node_modules above the release: ' + folder);
  }
  // The bundle carries OEP's Application parser and its runtime dependencies; only Node built-ins stay imports.
  const bundle = readFileSync(join(release, 'sdk', 'oep-app.mjs'), 'utf8');
  const builtIn = (specifier: string) => specifier.startsWith('node:') || specifier === 'module';
  for (const pattern of [/\bfrom\s*["']([^"']+)["']/g, /\brequire\(\s*["']([^"']+)["']\s*\)/g, /\bimport\(\s*["']([^"']+)["']\s*\)/g]) {
    for (const [, specifier] of bundle.matchAll(pattern)) assert.ok(builtIn(specifier), 'bundled import ' + specifier);
  }
  // A require or a dynamic import of anything but a string literal would load a module the check cannot see.
  assert.doesNotMatch(bundle, /\b(?:require|import)\(\s*[^"'\s)]/, 'no computed require or import');

  // The agent terminal's environment: standard Windows variables, OEP's Python for its file probe, and no Node.js.
  const python = spawnSync('python', ['-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' }).stdout.trim();
  assert.ok(python, 'Python is needed for the Windows file probe, as in OEP');
  const system = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
  const base = { SystemRoot: process.env.SystemRoot, windir: process.env.windir, ComSpec: process.env.ComSpec,
    PATHEXT: process.env.PATHEXT, TEMP: process.env.TEMP, TMP: process.env.TMP, PATH: [system, dirname(python)].join(';') };
  assert.equal(resolveProgram('node', base), undefined, 'no Node.js on PATH');
  const location = appSdkLocation(release);
  assert.equal(location.root, join(release, 'sdk'));
  const env = withAppSdkPath(base, location.bin);
  // The SDK's bin folder is first on PATH, also when the same folder was already further down.
  assert.equal(env.PATH!.split(';')[0], location.bin);
  const moved = withAppSdkPath({ ...base, PATH: [system, location.bin + '\\', dirname(python)].join(';') }, location.bin);
  assert.deepEqual(moved.PATH!.split(';'), [location.bin, system, dirname(python)]);
  const command = resolveProgram('oep-app', env);
  assert.equal(command?.toLowerCase(), join(release, 'sdk', 'bin', 'oep-app.cmd').toLowerCase());
  const installRoot = dirname(release);
  const before = tree(installRoot);
  const oepApp = (...args: string[]) => {
    // As runTerminalFolder starts a batch command: cmd.exe /d /s /c "<command> <arguments>".
    const line = '"' + ['"' + command + '"', ...args.map(arg => '"' + arg + '"')].join(' ') + '"';
    const result = spawnSync(env.ComSpec ?? join(system, 'cmd.exe'), ['/d', '/s', '/c', line],
      { cwd: project, env, encoding: 'utf8', windowsVerbatimArguments: true, timeout: 60_000 });
    assert.ifError(result.error);
    return result;
  };
  const ok = (...args: string[]) => {
    const result = oepApp(...args);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    return result.stdout;
  };

  const info = ok('info');
  assert.match(info, /OEP Application SDK 1\.0\.57 \(bundled with OEP\)/);
  assert.match(info, /Manifest formats: oep\.app\/v1, oep\.plugin\/v1/);
  assert.ok(info.includes(join(release, 'sdk', 'templates', 'hello')), info);
  assert.match(ok('new', 'hello', 'my-app'), /Copied template hello/);
  assert.ok(existsSync(join(project, 'my-app', 'manifest.json')) && existsSync(join(project, 'my-app', 'payload', 'greet.py')));
  const validation = ok('validate', 'my-app');
  assert.match(validation, /Valid: example\.hello 1\.0\.0 \(oep\.app\/v1\), 4 payload files, 1 events/);
  assert.match(validation, /Event example\.hello\.greeting \(normal\) -> owner/);
  const packed = ok('pack', 'my-app');
  const file = join(project, 'dist', 'example.hello-1.0.0-unsigned-dev.oepapp');
  assert.ok(packed.includes(file), packed);
  const bytes = readFileSync(file);
  const { digest } = verifyPackage(bytes);
  assert.ok(packed.includes(digest) && validation.includes(digest));

  // A page with its own code: the page-ui template validates and packs, and `preview` serves it with OEP's page rules
  // from the packaged layout (its fake host and OEP's bridge host come from sdk/preview).
  assert.match(ok('new', 'page-ui', 'my-page'), /Copied template page-ui/);
  assert.match(ok('validate', 'my-page'), /Page UI: 1 page\(s\), 7 files, \d+ bytes, bridge \^1\.0/);
  assert.match(ok('pack', 'my-page'), /Packed example\.pageui 1\.0\.0/);
  {
    const line = '"' + ['"' + command + '"', '"preview"', '"my-page"'].join(' ') + '"';
    const child = spawn(env.ComSpec ?? join(system, 'cmd.exe'), ['/d', '/s', '/c', line],
      { cwd: project, env, windowsVerbatimArguments: true, stdio: ['ignore', 'pipe', 'pipe'] });
    try {
      let output = '';
      const url = await new Promise<string>((done, fail) => {
        const timer = setTimeout(() => fail(new Error('preview did not start: ' + output)), 60_000);
        const read = (chunk: Buffer) => {
          output += chunk;
          const found = /Preview: (http:\/\/127\.0\.0\.1:\d+\/)/.exec(output);
          if (found) { clearTimeout(timer); done(found[1]); }
        };
        child.stdout.on('data', read);
        child.stderr.on('data', read);
        child.once('exit', () => fail(new Error('preview exited: ' + output)));
      });
      const config = await (await fetch(url + 'config')).json() as { application: { id: string }; methods: string[] };
      assert.equal(config.application.id, 'example.pageui');
      assert.ok(config.methods.includes('jobs.start') && !config.methods.includes('data.read'));
      const page = await fetch(url + 'ui/index.html');
      assert.equal(page.status, 200);
      assert.match(page.headers.get('content-security-policy') ?? '', /connect-src 'none'/);
      for (const path of ['host.js', 'app-bridge-host.js', 'oep-tokens.css']) assert.equal((await fetch(url + path)).status, 200, path);
    } finally {
      spawnSync(join(system, 'taskkill.exe'), ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true });
    }
  }

  // Nothing is written into the installation, and an existing package is never overwritten.
  assert.equal(oepApp('pack', 'my-app').status, 1);
  assert.equal(oepApp('new', 'hello', join(release, 'sdk', 'mine')).status, 1);
  assert.equal(oepApp('pack', 'my-app', join(release, 'mine.oepapp')).status, 1);
  // The whole install root is refused: the OEP folder itself and the other installed versions.
  assert.equal(oepApp('new', 'hello', join(installRoot, 'mine')).status, 1);
  assert.equal(oepApp('pack', 'my-app', join(installRoot, '1.0.56', 'mine.oepapp')).status, 1);
  assert.equal(oepApp('pack', 'my-app', join(installRoot, 'current.oepapp')).status, 1);
  assert.deepEqual(tree(installRoot), before);

  // Git Bash does not use PATHEXT: `oep-app` there is the POSIX shim next to oep-app.cmd.
  const bash = join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Git', 'bin', 'bash.exe');
  if (existsSync(bash)) {
    const result = spawnSync(bash, ['-c', 'oep-app info && test -z "$ELECTRON_RUN_AS_NODE"'], { cwd: project, env, encoding: 'utf8', timeout: 60_000 });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /OEP Application SDK 1\.0\.57 \(bundled with OEP\)/);
  } else t.diagnostic('Git Bash not found: the POSIX shim was not run');

  // The package installs through the Applications install API, with the digest pack printed.
  const data = join(root, 'data');
  mkdirSync(join(data, 'web'), { recursive: true });
  const runtime = { root: data, version: '2.3.2', alias: 'synthetic', aliases: ['synthetic'], builtInAliases: ['synthetic'],
    aliasHealth: () => [], redact: (value: string) => value,
    endpoint: { request: async () => new Response(null, { status: 503 }) } } as unknown as Runtime;
  const app = await startAdapter(join(data, 'web'), runtime, () => {}, false, undefined, undefined, undefined, undefined, undefined,
    { dataRoot: data, version: '1.0.57' });
  t.after(() => app.close());
  const api = await webAPI(app.pairURL());
  const json = async (response: Response) => {
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body));
    return body;
  };
  const preview = await json(await api.bytes('/api/applications/preview', 'example.hello-1.0.0-unsigned-dev.oepapp', Uint8Array.from(bytes)));
  assert.equal(preview.id, 'example.hello');
  assert.equal(preview.compatible, true);
  await json(await api.post('/api/applications/install', { token: preview.token }));
  const [installed] = await json(await api.get('/api/applications')) as { id: string; version: string; digest: string; status: string }[];
  assert.deepEqual([installed.id, installed.version, installed.status, installed.digest], ['example.hello', '1.0.0', 'enabled', digest]);
});
