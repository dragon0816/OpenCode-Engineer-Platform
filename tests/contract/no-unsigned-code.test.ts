// OEP ships and builds no program or library of its own, and compiles nothing while it runs (docs/DECISIONS.md,
// 2026-12-04 "No programs or libraries of OEP's own"). Field evidence: Symantec Endpoint Protection quarantined
// oep-job-helper.exe during setup and in the installed folder (Heur.AdvML), and flagged Windows PowerShell compiling C#
// with Add-Type under OEP.exe (SONAR.SuspLaunch).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { removeLegacyJobHelper } from '../../apps/adapter/src/runs/windows-job-helper.ts';
// @ts-expect-error The release scripts are plain JavaScript modules without type declarations.
import { binaryAllowlist, checkReleaseBinaries, isPortableExecutable } from '../../scripts/release/binary-allowlist.mjs';

/** The smallest content Windows takes for a program: "MZ", and at the offset stored at 0x3c the signature "PE\0\0". */
function portableExecutable() {
  const bytes = Buffer.alloc(0x80);
  bytes.write('MZ');
  bytes.writeUInt32LE(0x40, 0x3c);
  bytes.write('PE\0\0', 0x40, 'latin1');
  return bytes;
}
const text = Buffer.from('MZ is how this sentence starts, and it is no program.'.padEnd(0x80));

test('a release may hold only the listed third-party programs and libraries', () => {
  assert.equal(isPortableExecutable(portableExecutable()), true);
  assert.equal(isPortableExecutable(text), false);
  assert.equal(isPortableExecutable(Buffer.from('MZ')), false);
  const pe = portableExecutable();
  const allowed = {
    'OEP.exe': pe, 'ffmpeg.dll': pe, 'd3dcompiler_47.dll': pe, 'vendor/opencode/opencode.exe': pe,
    'vendor/python/python.exe': pe, 'vendor/python/python312.dll': pe, 'vendor/python/_ctypes.pyd': pe,
    'vendor/python/Lib/site-packages/pypdfium2_raw/pdfium.dll': pe, 'vendor/python-data/site-packages/numpy/_core/x.cp312-win_amd64.pyd': pe,
    'vendor/searxng/site-packages/lxml/etree.cp312-win_amd64.pyd': pe, 'node_modules/node-pty/prebuilds/win32-x64/conpty.node': pe,
    'scripts/windows/oep_job.py': Buffer.from('import ctypes\n'), 'docs/notes.txt': text,
  };
  const found = checkReleaseBinaries(allowed);
  assert.equal(found.total, 11);
  assert.equal(found.summary, 'OpenCode 1, Python 3, Python wheels 3, node-pty 1, Electron 3'.split(', ')
    .sort((a, b) => found.summary.indexOf(a) - found.summary.indexOf(b)).join(', '));
  assert.deepEqual(binaryAllowlist().map(({ name }: { name: string }) => name), ['OpenCode', 'Python', 'Python wheels', 'Node.js', 'node-pty', 'Electron']);

  // What 1.0.45 shipped, a program under another extension, a library in OEP's own folders, a second node-pty file,
  // and a file that only carries the extension.
  for (const path of ['vendor/oep/oep-job-helper.exe', 'vendor/oep/oep-system-proxy.exe', 'scripts/windows/helper.dat',
    'apps/adapter/native/oep.dll', 'scripts/windows/oep-helper.exe', 'node_modules/node-pty/prebuilds/win32-x64/winpty.dll',
    'vendor/python/Scripts/tool.exe', 'OEP-helper.exe', 'resources/app/addon.node']) {
    assert.throws(() => checkReleaseBinaries({ ...allowed, [path]: pe }), (error: Error) => error.message.endsWith(path), path);
  }
  assert.throws(() => checkReleaseBinaries({ ...allowed, 'apps/tool.exe': text }), /apps\/tool\.exe$/);
});

test('the repository holds no program, library or C# of OEP’s own, and the release build compiles none', () => {
  const tracked = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0').filter(Boolean);
  assert.deepEqual(tracked.filter(path => /\.(?:exe|dll|node|pyd|sys|msi)$/i.test(path)), []);
  // The one C# file left is the explicit development probe of phase 0. It is not part of a release.
  assert.deepEqual(tracked.filter(path => /\.(?:cs|csproj|vb|fs)$/i.test(path)), ['scripts/phase0/windows-job.cs']);
  const build = readFileSync('scripts/release/build-release.mjs', 'utf8') + readFileSync('scripts/release/build-desktop.mjs', 'utf8');
  assert.doesNotMatch(build, /windows-job\.cs|csc\.exe|compilers\.toolset|vendor\/oep|windows-helpers/i);
  assert.match(build, /checkReleaseBinaries\(/);
  for (const gone of ['scripts/release/windows-helpers.mjs', 'apps/adapter/src/runs/windows-release-helper.ts', 'scripts/windows/helper-process-job.cs',
    'scripts/windows/project-terminal-job.cs', 'scripts/windows/system-proxy-helper.cs', 'scripts/windows/helper-process-job.ps1',
    'scripts/windows/project-terminal.ps1', 'scripts/windows/runtime-job.ps1', 'scripts/windows/plugin-job.ps1',
    'scripts/windows/system-proxy-helper.ps1', 'scripts/windows/protect-job-helper.ps1', 'scripts/windows/Invoke-OEPProjectSecrets.ps1']) {
    assert.equal(existsSync(gone), false, gone);
  }
});

// Loading an assembly Windows already has (Add-Type -AssemblyName) compiles nothing. Everything else Add-Type does, and
// every other way to make code at run time, writes a new unsigned library and is what the antivirus flags.
const compiles = [
  /Add-Type\b(?![^\r\n]*-AssemblyName)/i, /\bcsc(?:\.exe)?\b/i, /CSharpCodeProvider|CodeDom\.Compiler|Reflection\.Emit|-OutputAssembly/i,
  /\[(?:System\.)?Reflection\.Assembly\]::Load/i,
];
/**
 * Scripts that still compile C#, each started by the owner and never by OEP in the background. They ran unchanged in
 * 1.0.45 on the company PCs without a warning. Removing one from the scripts means removing it here.
 */
const ownerStarted = new Map([
  ['scripts/windows/Install-OEPDesktop.ps1', 'setup: the progress bar of the installer window'],
  ['scripts/windows/Get-OEPDesktopGatewayChoice.ps1', 'setup: reads the saved gateway address for the wizard page'],
  ['scripts/windows/OEP-Maintenance.ps1', 'setup, upgrade and rollback: the checked archive reader'],
  ['scripts/windows/Pick-OEPLocalReference.ps1', 'the owner clicks "attach a folder": the Explorer folder dialog'],
]);

test('nothing OEP starts by itself compiles code at run time', () => {
  const found = new Map<string, number[]>();
  for (const root of ['apps', 'packages', 'plugins', 'workers', 'scripts/windows', 'scripts/release', 'scripts/plugins', 'scripts/knowledge']) {
    for (const file of readdirSync(root, { recursive: true, withFileTypes: true })) {
      const path = join(file.parentPath, file.name).replaceAll('\\', '/');
      if (!file.isFile() || /\/(?:vendor|default-skills|node_modules)\//.test(path) || /\.test\./.test(path)) continue;
      if (!['.ts', '.js', '.mjs', '.cjs', '.py', '.ps1', '.psm1', '.vbs', '.cmd', '.bat', '.nsi', '.json'].includes(extname(path))) continue;
      // Comments explain what was removed; only code counts.
      const lines = readFileSync(path, 'utf8').split(/\r?\n/);
      let docstring = false;
      for (const [index, line] of lines.entries()) {
        if (extname(path) === '.py' && (line.match(/"""/g)?.length ?? 0) % 2 === 1) { docstring = !docstring; continue; }
        if (docstring || /^\s*(?:\/\/|\/\*|\*|#|;|')/.test(line)) continue;
        const code = line.replace(/\s(?:\/\/|#)\s.*$/, '');
        if (compiles.some(pattern => pattern.test(code))) found.set(path, [...(found.get(path) ?? []), index + 1]);
      }
    }
  }
  assert.deepEqual([...found.keys()].sort(), [...ownerStarted.keys()].sort(),
    [...found].map(([path, lines]) => path + ':' + lines.join(',')).join(' '));
  // None of them is a script the adapter or the launcher starts for a Job, a proxy lookup or a credential.
  const background = ['apps/launcher/src/job-object.ts', 'apps/adapter/src/plugins/python.ts', 'apps/adapter/src/runs/project-writer-jobs.ts',
    'apps/adapter/src/runs/terminal-folder.ts', 'apps/adapter/src/runs/external-direct.ts', 'apps/adapter/src/http/project-terminal.ts',
    'apps/adapter/src/opencode/system-proxy.ts', 'apps/adapter/src/runs/secret-entry.ts', 'apps/adapter/src/llm-gateway/runtime.ts',
    'workers/python/oep_gateway/system_proxy.py', 'workers/files/windows_project.py'].map(path => readFileSync(path, 'utf8')).join('\n');
  for (const script of ownerStarted.keys()) assert.ok(!background.includes(script.split('/').at(-1)!), script);
  assert.doesNotMatch(background, /oep-job-helper|oep-system-proxy\.exe['"]\)|releaseHelper|OEP_JOB_ASSEMBLY/);
});

test('the program cache of 1.0.43 to 1.0.45 is removed, and nothing else in the data folder is', { skip: process.platform !== 'win32' }, t => {
  const data = mkdtempSync(join(resolve('.phase0/tmp'), 'legacy-cache-'));
  t.after(() => rmSync(data, { recursive: true, force: true }));
  const build = join(data, 'job-helper', '0123456789abcdef');
  mkdirSync(build, { recursive: true });
  writeFileSync(join(build, 'oep-job-helper.exe'), portableExecutable());
  writeFileSync(join(build, 'manifest.json'), '{}');
  mkdirSync(join(data, 'job-helper.rejected-0a1b2c3d'));
  writeFileSync(join(data, 'job-helper.rejected-0a1b2c3d', 'kept.txt'), 'set aside by 1.0.44');
  mkdirSync(join(data, 'web'));
  writeFileSync(join(data, 'web', 'kept.txt'), 'data');
  removeLegacyJobHelper({ OEP_DATA_DIR: data });
  assert.deepEqual(readdirSync(data).sort(), ['job-helper.rejected-0a1b2c3d', 'web']);
  assert.equal(readFileSync(join(data, 'web', 'kept.txt'), 'utf8'), 'data');
  removeLegacyJobHelper({ OEP_DATA_DIR: data });

  // A junction in the cache's place is not followed and not removed: its target is not OEP's.
  const target = join(data, 'elsewhere');
  mkdirSync(target);
  writeFileSync(join(target, 'kept.txt'), 'someone else’s');
  symlinkSync(target, join(data, 'job-helper'), 'junction');
  removeLegacyJobHelper({ OEP_DATA_DIR: data });
  assert.equal(readFileSync(join(target, 'kept.txt'), 'utf8'), 'someone else’s');
  assert.ok(readdirSync(data).includes('job-helper'));
  // Without an absolute data folder nothing is touched.
  removeLegacyJobHelper({ OEP_DATA_DIR: 'relative' });
  removeLegacyJobHelper({});
});
