import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import { pipeline } from 'node:stream/promises';

export const giteaPin = {
  version: '28.4.0',
  license: 'MIT',
  sha256: 'f67cfc9179dbcf43d730622df5006ee2fa64f626422c734cea89af50f7ad7cc3',
  url: 'https://dl.gitea.com/gitea/28.4.0/gitea-28.4.0-windows-amd64.exe',
  source: 'https://github.com/go-gitea/gitea/tree/v28.4.0',
} as const;

export async function verifyGitea(file: string) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  if (hash.digest('hex') !== giteaPin.sha256) throw new Error('Pinned Gitea SHA-256 mismatch.');
}

export async function downloadGitea(file: string) {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('The Gitea pin requires Windows x64.');
  try { await verifyGitea(file); return; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  await mkdir(dirname(file), { recursive: true });
  const partial = file + '.' + process.pid + '.download';
  try {
    const response = await fetch(giteaPin.url, { redirect: 'error', signal: AbortSignal.timeout(300_000) });
    if (!response.ok || !response.body) throw new Error('Gitea download returned HTTP ' + response.status + '.');
    await pipeline(response.body, createWriteStream(partial, { flags: 'wx' }));
    await verifyGitea(partial);
    await rename(partial, file);
  } catch (error) {
    throw new Error('Unable to download or verify ' + basename(file) + ' from ' + giteaPin.url +
      ' (' + (error instanceof Error ? error.message : 'unknown error') + ').');
  } finally {
    await rm(partial, { force: true });
  }
}
