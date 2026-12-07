#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { userInfo } from 'node:os';
import { parentPort, Worker, workerData } from 'node:worker_threads';
import { idPattern, loadConfig, loopback, readSecrets } from './config.ts';
import { acquireRoot, backup, connectLauncher, deploy, namedTunnel, restore, serviceXml, withRootOffline } from './operations.ts';
import { downloadGitea, giteaPin, winswPin } from './pin.ts';
import { certificate, certificateStatus } from './certificate.ts';
import { dataAclStatus, secureDataRoot } from './acl.ts';
import { entry } from './processes.ts';
import { PushRefused, scanBudgetMs, scanInput, scanPush, scanTimedOut } from './push-scan.ts';
import { recordReceive } from './receive.ts';
import { startServer } from './server.ts';
import { State } from './state.ts';

const scanFailed = 'OEP could not inspect the outgoing Git objects. The push was rejected.';

async function scan() {
  const deadline = Date.now() + scanBudgetMs;
  const input = scanInput();
  const message = await new Promise<string | null>(resolve => {
    const worker = new Worker(entry, { argv: ['hook', 'scan-worker'], workerData: { input, deadline } });
    const timer = setTimeout(() => {
      worker.unref();
      void worker.terminate();
      resolve(scanTimedOut);
    }, Math.max(0, deadline - Date.now()));
    worker.once('message', (result: string | null) => { clearTimeout(timer); resolve(result); });
    worker.once('error', () => { clearTimeout(timer); resolve(scanFailed); });
    worker.once('exit', () => { clearTimeout(timer); resolve(scanFailed); });
  });
  if (message) throw new Error(message);
}

/** The Windows account recorded in the member audit. */
function operatorAccount() {
  const user = userInfo().username;
  return process.env.USERDOMAIN ? process.env.USERDOMAIN + '\\' + user : user;
}

async function local(path: string, method: string, name?: string) {
  const config = loadConfig();
  const response = await fetch(config.internalOrigin + '/control/' + path, {
    method, headers: { authorization: 'Bearer ' + readSecrets(config).control, 'content-type': 'application/json' },
    body: name === undefined ? undefined : JSON.stringify({ name, actor: operatorAccount() }), signal: AbortSignal.timeout(120_000),
  }).catch(() => { throw new Error('Could not connect to the local KB server control listener.'); });
  const value = await response.json();
  if (!response.ok) throw new Error(typeof value.error === 'string' ? value.error : 'Operator request failed.');
  console.log(JSON.stringify(value, null, 2));
}

async function main() {
  const [command, action, argument, extra] = process.argv.slice(2);
  if (command === 'hook') {
    if (action === 'scan') { await scan(); return; }
    if (action === 'scan-worker' && parentPort) {
      let result = null;
      try { scanPush(workerData.input, workerData.deadline); }
      catch (error) { result = error instanceof PushRefused ? error.message : scanFailed; }
      parentPort.postMessage(result);
      return;
    }
    if (action === 'record' && idPattern.test(argument) && extra) {
      try { recordReceive(argument, extra); }
      catch { throw new Error('KB push journaling or ref retention failed. The server will reconcile branch state.'); }
      return;
    }
  }
  if (command === 'pin') { console.log(JSON.stringify(action === 'winsw' ? winswPin : giteaPin, null, 2)); return; }
  if (command === 'download') { await downloadGitea(loadConfig().binary); console.log('Verified Gitea ' + giteaPin.version + '.'); return; }
  if (command === 'serve') {
    const server = await startServer(loadConfig());
    for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { void server.stop(); });
    console.log('OEP Knowledge Server ready.');
    await server.done;
    return;
  }
  if (command === 'stop') { await local('stop', 'POST'); return; }
  if (command === 'status') {
    const config = loadConfig();
    const dataAcl = dataAclStatus(config);
    const tls = certificateStatus(config);
    if (dataAcl.warning) console.warn(dataAcl.warning);
    if (tls.warning) console.warn(tls.warning);
    console.log(JSON.stringify({ dataAcl, tls }, null, 2));
    return;
  }
  if (command === 'cert' && action === 'renew') {
    const config = loadConfig();
    const release = acquireRoot(config.root);
    try { await certificate(config, true); }
    finally { release(); }
    console.log('LAN TLS certificate renewed. Verify its fingerprint and update client trust before starting the server.');
    console.log(JSON.stringify(certificateStatus(config), null, 2));
    return;
  }
  if (command === 'secure-data-root') {
    const config = loadConfig();
    secureDataRoot(config, apply => withRootOffline(config.root, apply));
    console.log('KB data root ACL verified.');
    return;
  }
  if (command === 'refs' && action === 'history' && idPattern.test(argument)) {
    const config = loadConfig();
    if (!existsSync(config.stateFile)) throw new Error('KB registry not found.');
    const state = new State(config.stateFile);
    try {
      if (!state.kb(argument)) throw new Error('Knowledge base not found. Pass the repository UUID.');
      console.log(JSON.stringify(state.refHistory(argument), null, 2));
    } finally { state.close(); }
    return;
  }
  if (command === 'member') {
    if (action === 'list') { await local('member', 'GET'); return; }
    if (action === 'history') { await local('member/history', 'GET'); return; }
    if ((action === 'add' || action === 'revoke' || action === 'enable') && argument) {
      await local('member/' + action, 'POST', argument); return;
    }
    // Prints {member, origin, fingerprint, expiresAt, code}. The token appears only inside the code.
    if (action === 'connect-code' && argument) { await local('member/connect-code', 'POST', argument); return; }
  }
  if (command === 'backup' && action) { backup(loadConfig(), action); console.log('KB backup created.'); return; }
  if (command === 'restore' && action) {
    restore(loadConfig(), action);
    console.log('KB backup restored. All members are inactive. After starting the server, run kb-server member enable <name> for each returning member to issue a new token.');
    return;
  }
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
  if (command === 'deploy' && action) {
    const install = await deploy(loadConfig(), action);
    console.log('Deployed the KB bundle and verified WinSW in ' + install + '.');
    console.log('Double-click ' + connectLauncher + ' in that folder to create a member connect code.');
    console.log('Generate the service configuration with kb-server install-service <install-dir>.');
    return;
  }
  if (command === 'install-service' && action) {
    const config = loadConfig();
    if (config.insecure || config.quick) throw new Error('Use LAN TLS and an optional named tunnel in the service configuration.');
    console.log(await serviceXml(config, action));
    return;
  }
  throw new Error('Usage: kb-server download | deploy <install-dir> | serve | stop | status | cert renew | secure-data-root | ' +
    'member add|enable|revoke|connect-code <name> | member list | member history | refs history <kb> | backup <new-dir> | restore <backup-dir> | ' +
    'install-service <install-dir> | tunnel config <uuid> <credentials-file> | tunnel quick | pin [winsw]');
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : 'KB server command failed.');
  process.exitCode = 1;
});
