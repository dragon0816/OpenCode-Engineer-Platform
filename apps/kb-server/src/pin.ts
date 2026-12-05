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

export const winswPin = {
  version: '2.14.2',
  license: 'MIT',
  sha256: '77bc980a0ad882ada588d7682ad4281fcdf4a540e6dd599e35d3a28d1f622448',
  url: 'https://github.com/winsw/winsw/releases/download/v2.14.2/WinSW-x64.exe',
  source: 'https://github.com/winsw/winsw/tree/v2.14.2',
} as const;

type Pin = typeof giteaPin | typeof winswPin;

async function verify(file: string, name: string, pin: Pin) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  if (hash.digest('hex') !== pin.sha256) throw new Error('Pinned ' + name + ' SHA-256 mismatch.');
}

async function download(file: string, name: string, pin: Pin) {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('The ' + name + ' pin requires Windows x64.');
  try { await verify(file, name, pin); return; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  await mkdir(dirname(file), { recursive: true });
  const partial = file + '.' + process.pid + '.download';
  try {
    const response = await fetch(pin.url, { redirect: pin === winswPin ? 'follow' : 'error', signal: AbortSignal.timeout(300_000) });
    if (!response.ok || !response.body || !response.url.startsWith('https://')) throw new Error(name + ' download failed (HTTP ' + response.status + ').');
    await pipeline(response.body, createWriteStream(partial, { flags: 'wx' }));
    await verify(partial, name, pin);
    await rename(partial, file);
  } catch (error) {
    throw new Error('Unable to download or verify ' + basename(file) + ' from ' + pin.url +
      ' (' + (error instanceof Error ? error.message : 'unknown error') + ').');
  } finally {
    await rm(partial, { force: true });
  }
}

export const verifyGitea = (file: string) => verify(file, 'Gitea', giteaPin);
export const downloadGitea = (file: string) => download(file, 'Gitea', giteaPin);
export const verifyWinSW = (file: string) => verify(file, 'WinSW', winswPin);
export const downloadWinSW = (file: string) => download(file, 'WinSW', winswPin);
