#!/usr/bin/env node
import { fileURLToPath } from 'node:url';
import { loadConfig, loopback, readSecrets } from './config.ts';
import { backup, namedTunnel, restore, serviceXml } from './operations.ts';
import { downloadGitea, giteaPin } from './pin.ts';
import { startServer } from './server.ts';

async function local(path: string, method: string, name?: string) {
  const config = loadConfig();
  const response = await fetch(config.internalOrigin + '/control/' + path, {
    method, headers: { authorization: 'Bearer ' + readSecrets(config).control, 'content-type': 'application/json' },
    body: name === undefined ? undefined : JSON.stringify({ name }), signal: AbortSignal.timeout(120_000),
  }).catch(() => { throw new Error('Could not connect to the local KB server control listener.'); });
  const value = await response.json();
  if (!response.ok) throw new Error(typeof value.error === 'string' ? value.error : 'Operator request failed.');
  console.log(JSON.stringify(value, null, 2));
}

async function main() {
  const [command, action, argument, extra] = process.argv.slice(2);
  if (command === 'pin') { console.log(JSON.stringify(giteaPin, null, 2)); return; }
  if (command === 'download') { await downloadGitea(loadConfig().binary); console.log('Verified Gitea ' + giteaPin.version + '.'); return; }
  if (command === 'serve') {
    const server = await startServer(loadConfig());
    for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { void server.stop(); });
    console.log('OEP Knowledge Server ready.');
    await server.done;
    return;
  }
  if (command === 'stop') { await local('stop', 'POST'); return; }
  if (command === 'member') {
    if (action === 'list') { await local('member', 'GET'); return; }
    if ((action === 'add' || action === 'revoke') && argument) { await local('member/' + action, 'POST', argument); return; }
  }
  if (command === 'backup' && action) { backup(loadConfig(), action); console.log('KB backup created.'); return; }
  if (command === 'restore' && action) { restore(loadConfig(), action); console.log('KB backup restored.'); return; }
  if (command === 'tunnel' && action === 'config' && argument && extra) {
    console.log(namedTunnel(loadConfig(), argument, extra));
    return;
  }
  if (command === 'tunnel' && action === 'quick') {
    const config = loadConfig();
    if (!config.quick || !config.tunnelPort) throw new Error('Enable OEP_KB_QUICK_TUNNEL and set OEP_KB_TUNNEL_PORT first.');
    console.log('Temporary Git/API URL. Cloudflare changes it on restart and disables SSE.');
    console.log(`.\\cloudflared.exe tunnel --url http://${loopback}:${config.tunnelPort}`);
    return;
  }
  if (command === 'install-service') {
    const config = loadConfig();
    if (config.insecure || config.quick) throw new Error('Use LAN TLS and an optional named tunnel in the service configuration.');
    console.log('Save the following as OepKnowledge.xml next to an operator-provided WinSW executable named OepKnowledge.exe.');
    console.log(serviceXml(fileURLToPath(import.meta.url)));
    console.log('In an elevated PowerShell, register it with .\\OepKnowledge.exe install');
    console.log('In Services, set OEP Knowledge Server to run as the dedicated service account with access to its private data root and Git.');
    console.log('Start it with .\\OepKnowledge.exe start and verify GET /v1/info over the configured HTTPS origin.');
    return;
  }
  throw new Error('Usage: kb-server download | serve | stop | member add <name> | member revoke <name> | member list | ' +
    'backup <new-dir> | restore <backup-dir> | install-service | tunnel config <uuid> <credentials-file> | tunnel quick | pin');
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : 'KB server command failed.');
  process.exitCode = 1;
});
