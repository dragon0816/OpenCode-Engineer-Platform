import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { unzipSync } from 'fflate';
import { signFile } from './desktop.mjs';

const compilerVersion = '4.14.0';
const compilerPackage = 'microsoft.net.compilers.toolset';
const compilerUrl = 'https://api.nuget.org/v3-flatcontainer/' + compilerPackage + '/' + compilerVersion + '/' +
  compilerPackage + '.' + compilerVersion + '.nupkg';
const compilerHash = '941a9cf3ea618d88d01a3dd6b1a45a06bcf07716a9f81ce4031caa3edd24a845';

/** Use the pinned Roslyn build tools so successive release ZIPs contain identical binaries. */
export async function bundleWindowsHelpers(files, root, scratch, download) {
  if (process.platform !== 'win32') return;
  const compiler = join(scratch, 'csc');
  mkdirSync(compiler);
  const prefix = 'tasks/net472/';
  const archive = unzipSync(await download(compilerUrl, compilerHash), {
    filter: ({ name }) => name.startsWith(prefix) && /^[\w.-]+$/.test(name.slice(prefix.length)),
  });
  for (const [path, bytes] of Object.entries(archive)) writeFileSync(join(compiler, path.slice(prefix.length)), bytes);
  const windows = process.env.SystemRoot;
  const framework = join(windows, 'Microsoft.NET', 'Framework64', 'v4.0.30319');
  for (const [name, entry, sources, references] of [
    ['oep-job-helper.exe', 'HelperProcessJob',
      ['scripts/phase0/windows-job.cs', 'scripts/windows/project-terminal-job.cs', 'scripts/windows/helper-process-job.cs'], []],
    ['oep-system-proxy.exe', 'SystemProxyHelper', ['scripts/windows/system-proxy-helper.cs'], ['System.Web.Extensions.dll']],
  ]) {
    const out = join(scratch, name);
    execFileSync(join(compiler, 'csc.exe'), ['/nologo', '/noconfig', '/nostdlib+', '/deterministic+', '/optimize+',
      '/target:exe', '/main:' + entry, '/out:' + out, '/pathmap:' + root + '=/_/oep',
      ...['mscorlib.dll', 'System.dll', 'System.Core.dll', ...references].map(ref => '/reference:' + join(framework, ref)),
      ...sources.map(source => join(root, source))], { cwd: scratch, windowsHide: true, stdio: 'pipe' });
    files['vendor/oep/' + name] = signFile(readFileSync(out), name);
  }
}
