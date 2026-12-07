import { randomUUID } from 'node:crypto';
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync,
  unlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { State } from './state.ts';
import { idPattern, loopback, type Config } from './config.ts';
import { bundled, drainForgeJob, entry, ownStartTime, startTime } from './processes.ts';
import { verifyInstallDirectory } from './acl.ts';
import { downloadWinSW, verifyWinSW } from './pin.ts';

const aclLock = 'server-acl.lock';

function readLock(file: string) {
  const raw = readFileSync(file, 'utf8').trim();
  const record = /^\d+$/.test(raw) ? { pid: Number(raw), started: undefined } : JSON.parse(raw);
  const { pid, started } = record;
  if (!Number.isInteger(pid) || pid <= 0 || pid > 0xffffffff) throw new Error('Invalid KB server lock PID.');
  return { pid, started };
}

function writeLock(file: string) {
  const next = file + '.next';
  writeFileSync(next, JSON.stringify({ pid: process.pid, started: ownStartTime() }) + '\n', { mode: 0o600 });
  renameSync(next, file);
}

export function acquireRoot(root: string) {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const file = join(root, 'server.lock');
  const maintenance = join(root, aclLock);
  const checkMaintenance = () => {
    let record;
    try { record = readLock(maintenance); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
    if (startTime(record.pid) === record.started) {
      throw new Error('KB data-root ACL maintenance is running. Retry when it finishes.');
    }
    return true;
  };
  checkMaintenance();
  // The OS releases SQLite's exclusive lock on crash. It serializes inspection and replacement of server.lock.
  const guard = new DatabaseSync(join(root, 'server-guard.sqlite'));
  const locked = () => new Error('The KB data root is locked. Stop the running server first.');
  try {
    try { guard.exec('BEGIN EXCLUSIVE'); }
    catch (error) { if ((error as { errcode?: number }).errcode === 5) throw locked(); throw error; }
    if (checkMaintenance()) unlinkSync(maintenance);
    if (existsSync(file)) {
      const { pid, started } = readLock(file);
      const current = startTime(pid);
      if (current && started === undefined) {
        throw new Error('A legacy KB server lock points to a running PID. Check that PID in Task Manager. Stop the legacy KB server, or if the PID was reused, confirm the server is stopped and remove server.lock before retrying.');
      }
      if (current && started === current) throw locked();
      drainForgeJob(root);
    }
    writeLock(file);
  } catch (error) {
    guard.close();
    throw error;
  }
  return () => { try { unlinkSync(file); } finally { guard.close(); } };
}

export function withRootOffline(root: string, apply: () => void) {
  const marker = join(root, aclLock);
  const release = acquireRoot(root);
  let reserved = false;
  // Reserve the offline operation while releasing both server.lock and SQLite before changing ownership.
  try {
    try { writeLock(marker); reserved = true; }
    finally { release(); }
    apply();
  } finally { if (reserved) unlinkSync(marker); }
}

const backupFiles = ['oep.sqlite', 'oep.sqlite-wal', 'g/gitea.sqlite', 'g/gitea.sqlite-wal', 'g/repos', 'g/data',
  'g/app.ini', 'secrets.json', 'tls'] as const;
const backupRequired = ['oep.sqlite', 'g/gitea.sqlite', 'g/repos', 'g/data', 'g/app.ini', 'secrets.json'] as const;

function within(parent: string, child: string) {
  const path = relative(parent, child);
  return !path || path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path);
}

function copyTree(source: string, target: string) {
  const entry = lstatSync(source);
  if (entry.isSymbolicLink()) throw new Error('KB backup paths may only contain ordinary files and directories.');
  if (entry.isDirectory()) {
    mkdirSync(target, { recursive: true, mode: 0o700 });
    for (const item of readdirSync(source)) copyTree(join(source, item), join(target, item));
  } else if (entry.isFile()) {
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    cpSync(source, target, { force: false, errorOnExist: true });
  } else throw new Error('Unsupported KB backup entry.');
}

function snapshot(source: string, target: string, restore: boolean) {
  const root = resolve(source);
  const output = resolve(target);
  if (within(root, output) || within(output, root) || existsSync(output)) {
    throw new Error('Choose a new output directory outside the source.');
  }
  if (restore && readFileSync(join(root, 'backup-version'), 'utf8') !== 'oep-kb-backup/1\n') {
    throw new Error('Unsupported KB backup format.');
  }
  for (const name of backupRequired) if (!existsSync(join(root, name))) {
    throw new Error('The source is missing a required KB backup component.');
  }
  const staging = output + '.partial-' + randomUUID();
  mkdirSync(staging, { recursive: true, mode: 0o700 });
  try {
    for (const name of backupFiles) if (existsSync(join(root, name))) copyTree(join(root, name), join(staging, name));
    const forge = new DatabaseSync(join(staging, 'g', 'gitea.sqlite'));
    try {
      if (forge.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok') throw new Error('Gitea database integrity check failed.');
    } finally { forge.close(); }
    const state = new State(join(staging, 'oep.sqlite'));
    try {
      if (state.db.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok') throw new Error('KB registry integrity check failed.');
      if (restore) {
        state.db.prepare("UPDATE metadata SET value = ? WHERE key = 'epoch'").run(randomUUID());
        state.db.exec('UPDATE members SET active = 0');
      }
      state.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } finally { state.close(); }
    if (!restore) writeFileSync(join(staging, 'backup-version'), 'oep-kb-backup/1\n', { mode: 0o600 });
    renameSync(staging, output);
  } finally { rmSync(staging, { recursive: true, force: true }); }
}

export function backup(config: Config, destination: string) {
  const unlock = acquireRoot(config.root);
  try { snapshot(config.root, destination, false); }
  finally { unlock(); }
}

export function restore(config: Config, source: string) {
  snapshot(source, config.root, true);
}

export function namedTunnel(config: Config, id: string, credentials: string) {
  if (!config.tunnelPort || !config.tunnelOrigin || !idPattern.test(id) || !isAbsolute(credentials) ||
      /[\r\n]/.test(credentials)) throw new Error('Set the named tunnel origin/port and provide a tunnel UUID and absolute credentials file.');
  const host = new URL(config.tunnelOrigin).host;
  if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])$/.test(host) || !host.includes('.')) {
    throw new Error('The named tunnel origin must use an HTTPS hostname on the default port.');
  }
  return `tunnel: ${id}
credentials-file: ${JSON.stringify(credentials)}
ingress:
  - hostname: ${host}
    service: http://${loopback}:${config.tunnelPort}
    originRequest:
      httpHostHeader: ${host}
  - service: http_status:404`;
}

const escapeXml = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const runtimeFiles = ['kb-server.mjs', 'oep_job.py', 'KB-DataAcl.ps1', 'KB-ConnectCode.ps1'];
export const connectLauncher = '產生連線碼.cmd';

/**
 * Writes the double-click launcher that creates a member connect code. It runs KB-ConnectCode.ps1 with this
 * Node and the configuration the operator deployed with, so the operator needs no environment of their own.
 */
export function writeConnectLauncher(config: Config, target: string, node = process.execPath) {
  const env = { OEP_KB_ROOT: config.root, OEP_KB_LAN_HOST: config.host, OEP_KB_LAN_PORT: String(config.apiPort),
    OEP_KB_LAN_ORIGIN: config.lanOrigin, OEP_KB_GITEA_PORT: String(config.forgePort), OEP_KB_INTERNAL_PORT: String(config.internalPort),
    ...(config.insecure && { OEP_KB_INSECURE_LOOPBACK: '1' }) };
  writeFileSync(join(target, 'kb-connect.json'), JSON.stringify({ node, env }, null, 2) + '\n');
  writeFileSync(join(target, connectLauncher),
    '@echo off\r\n"%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0KB-ConnectCode.ps1"\r\n');
}

export async function deploy(config: Config, destination: string) {
  const target = resolve(destination);
  if (within(config.root, target) || within(target, config.root)) throw new Error('Use a separate install directory outside the KB data root.');
  verifyInstallDirectory(target, config.serviceAccount);
  const source = bundled ? dirname(entry) : fileURLToPath(new URL('../../../.phase0/build/kb-server/', import.meta.url));
  if (runtimeFiles.some(file => !existsSync(join(source, file)))) throw new Error('Run npm run build before deploying the KB server.');
  await downloadWinSW(join(target, 'OepKnowledge.exe'));
  if (source !== target) {
    for (const file of runtimeFiles) {
      const next = join(target, file + '.' + randomUUID() + '.next');
      try {
        cpSync(join(source, file), next, { force: false, errorOnExist: true });
        renameSync(next, join(target, file));
      } finally { rmSync(next, { force: true }); }
    }
  }
  writeConnectLauncher(config, target);
  return target;
}

export async function serviceXml(config: Config, directory: string) {
  const install = resolve(directory);
  verifyInstallDirectory(install, config.serviceAccount);
  const server = join(install, 'kb-server.mjs');
  if (runtimeFiles.some(file => !existsSync(join(install, file)))) throw new Error('Deploy the KB server before generating its service XML.');
  await verifyWinSW(join(install, 'OepKnowledge.exe'));
  const keys = ['OEP_KB_ROOT', 'OEP_KB_GITEA', 'OEP_KB_LAN_HOST', 'OEP_KB_LAN_PORT', 'OEP_KB_LAN_ORIGIN',
    'OEP_KB_GITEA_PORT', 'OEP_KB_INTERNAL_PORT', 'OEP_KB_TUNNEL_PORT', 'OEP_KB_TUNNEL_ORIGIN',
    'OEP_KB_TLS_CERT', 'OEP_KB_TLS_KEY', 'OEP_KB_SERVICE_ACCOUNT', 'OEP_PYTHON'];
  const settings = { ...process.env, OEP_KB_ROOT: config.root, OEP_KB_GITEA: config.binary } as NodeJS.ProcessEnv;
  const environment = keys.flatMap(key => settings[key] ?
    ['  <env name="' + key + '" value="' + escapeXml(settings[key]!) + '"/>'] : []).join('\n');
  return `<service>
  <id>OepKnowledge</id>
  <name>OEP Knowledge Server</name>
  <description>Serves OEP knowledge repositories and supervises the local Gitea process.</description>
  <executable>${escapeXml(process.execPath)}</executable>
  <workingdirectory>${escapeXml(install)}</workingdirectory>
  <arguments>"${escapeXml(server)}" serve</arguments>
  <stoparguments>"${escapeXml(server)}" stop</stoparguments>
  <stoptimeout>45 sec</stoptimeout>
  <startmode>Automatic</startmode>
  <onfailure action="restart" delay="10 sec"/>
${environment}
</service>`;
}
