import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createConnection, createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { GitRunner } from '../../apps/adapter/src/knowledge-git/git.ts';
import { until, waitForExit } from '../../scripts/phase0/probe-http.ts';

async function loopbackPort(server: Server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return (server.address() as AddressInfo).port;
}

function sshProcessTree(port: number) {
  type Process = { Name: string; ProcessId: number; ParentProcessId: number; CommandLine?: string };
  const powershell = join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const output = execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-Command',
    `Get-CimInstance Win32_Process -Filter "Name = 'ssh.exe' OR Name = 'sh.exe' OR Name = 'git.exe'" | ` +
    'Select-Object Name,ProcessId,ParentProcessId,CommandLine | ConvertTo-Json -Compress'], { encoding: 'utf8', windowsHide: true });
  const processes = ([] as Process[]).concat(JSON.parse(output));
  const tree: Process[] = [];
  let processEntry = processes.find(entry => entry.Name === 'ssh.exe' && entry.CommandLine?.includes(`-p ${port} `));
  while (processEntry) {
    tree.push(processEntry);
    const parent = processEntry.ParentProcessId;
    processEntry = processes.find(entry => entry.ProcessId === parent);
  }
  return tree;
}

test('Windows Git opens an SSH connection and Stop ends git, sh, and ssh', { timeout: 60_000 }, async context => {
  const openSsh = join(process.env.SystemRoot ?? '', 'System32', 'OpenSSH');
  const sshd = join(openSsh, 'sshd.exe');
  const keygen = join(openSsh, 'ssh-keygen.exe');
  if (process.platform !== 'win32' || ![sshd, keygen, join(openSsh, 'ssh.exe')].every(existsSync)) {
    context.skip('Requires the installed Windows OpenSSH client and server. No SSH server dev dependency is available.');
    return;
  }

  const parent = resolve('.phase0');
  mkdirSync(parent, { recursive: true });
  const root = mkdtempSync(join(parent, 'ssh-'));
  const key = join(root, 'host-key');
  const config = join(root, 'sshd-config');
  const allocator = createServer();
  const serverPort = await loopbackPort(allocator);
  allocator.close();
  await once(allocator, 'close');
  execFileSync(keygen, ['-q', '-t', 'ed25519', '-N', '', '-f', key], { windowsHide: true });
  writeFileSync(config, `ListenAddress 127.0.0.1\nHostKey "${key.replaceAll('\\', '/')}"\nPasswordAuthentication no\n`);
  const server = spawn(sshd, ['-D', '-e', '-d', '-f', config, '-p', String(serverPort)], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
  const stopped = once(server, 'close');
  let log = '';
  server.stderr.setEncoding('utf8').on('data', chunk => { log += chunk; });

  // Hold the server's identification so Git stays blocked in the handshake until Stop.
  const disconnected = Promise.withResolvers<boolean>();
  let client: Socket | undefined;
  let upstream: Socket | undefined;
  let clientBanner = '';
  let serverBanner = '';
  const gate = createServer(socket => {
    client = socket;
    upstream = createConnection(serverPort, '127.0.0.1');
    socket.setEncoding('ascii').on('data', chunk => { clientBanner += chunk; });
    upstream.setEncoding('ascii').on('data', chunk => { serverBanner += chunk; });
    socket.on('error', () => socket.destroy());
    upstream.on('error', () => upstream?.destroy());
    socket.once('close', () => disconnected.resolve(true));
  });
  const stop = new AbortController();
  let transfer: Promise<string> | undefined;
  try {
    await until(async () => {
      if (server.exitCode !== null) throw new Error(log);
      return log.includes('Server listening on 127.0.0.1') || undefined;
    });
    const port = await loopbackPort(gate);
    const git = new GitRunner(root, { authoring: true });
    transfer = git.text(['ls-remote', '--', `ssh://git@127.0.0.1:${port}/fixture.git`], { signal: stop.signal });
    await Promise.race([transfer, until(async () =>
      clientBanner.startsWith('SSH-2.0-') && serverBanner.startsWith('SSH-2.0-') || undefined)]);
    const tree = sshProcessTree(port);
    assert.match(tree.map(({ Name }) => Name).join(','), /^ssh\.exe,sh\.exe,git\.exe(?:,git\.exe)*$/);
    stop.abort();
    await assert.rejects(transfer, { reason: 'cancelled' });
    assert.equal(await waitForExit(disconnected.promise, 5000), true);
    for (const { Name, ProcessId } of tree) {
      assert.throws(() => process.kill(ProcessId, 0), { code: 'ESRCH' }, `${Name} (${ProcessId}) survived Stop`);
    }
  } finally {
    stop.abort();
    client?.destroy();
    upstream?.destroy();
    gate.close();
    server.kill();
    await stopped;
    await transfer?.catch(() => {});
    rmSync(root, { recursive: true, force: true });
  }
});
