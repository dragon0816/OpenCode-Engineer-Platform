import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { zipSync } from 'fflate';

export function desktopSetupArchive(root: string, source: string, version: string, extra: string[] = []) {
  const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
  const paths = ['OEP.exe', 'package.json', 'scripts/windows/Install-OEP.ps1', 'scripts/windows/gateway-handoff.ts', ...extra];
  const files = paths.map((path) => [path, readFileSync(join(source, path))] as const);
  const manifest = { format: 1, platform: 'windows-x64', variant: 'desktop', version,
    files: files.map(([path, bytes]) => ({ path, size: bytes.length, sha256: sha256(bytes) })) };
  const bytes = zipSync({ ...Object.fromEntries(files),
    'config/release.manifest.json': Buffer.from(JSON.stringify(manifest)) }, { level: 0 });
  const archive = join(root, 'release.zip');
  writeFileSync(archive, bytes);
  return ['-Source', archive, '-PackageSha256', sha256(bytes)];
}
