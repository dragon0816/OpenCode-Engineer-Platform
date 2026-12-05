import { randomUUID } from 'node:crypto';
import { closeSync, cpSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync,
  unlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { State } from './state.ts';
import { idPattern, loopback, type Config } from './config.ts';

export function acquireRoot(root: string) {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const file = join(root, 'server.lock');
  let fd: number;
  try { fd = openSync(file, 'wx', 0o600); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    throw new Error('The KB data root is locked. Stop the server. If its process crashed, verify the lock PID is gone before removing server.lock.');
  }
  try { writeFileSync(fd, String(process.pid) + '\n'); } finally { closeSync(fd); }
  return () => unlinkSync(file);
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
      if (restore) state.db.prepare("UPDATE metadata SET value = ? WHERE key = 'epoch'").run(randomUUID());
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

export function serviceXml(entry: string) {
  const keys = ['OEP_KB_ROOT', 'OEP_KB_GITEA', 'OEP_KB_LAN_HOST', 'OEP_KB_LAN_PORT', 'OEP_KB_LAN_ORIGIN',
    'OEP_KB_GITEA_PORT', 'OEP_KB_INTERNAL_PORT', 'OEP_KB_TUNNEL_PORT', 'OEP_KB_TUNNEL_ORIGIN',
    'OEP_KB_TLS_CERT', 'OEP_KB_TLS_KEY'];
  const environment = keys.flatMap(key => process.env[key] ?
    ['  <env name="' + key + '" value="' + escapeXml(process.env[key]!) + '"/>'] : []).join('\n');
  return `<service>
  <id>OepKnowledge</id>
  <name>OEP Knowledge Server</name>
  <description>Serves OEP knowledge repositories and supervises the local Gitea process.</description>
  <executable>${escapeXml(process.execPath)}</executable>
  <arguments>"${escapeXml(entry)}" serve</arguments>
  <stoparguments>"${escapeXml(entry)}" stop</stoparguments>
  <stoptimeout>45 sec</stoptimeout>
  <startmode>Automatic</startmode>
  <onfailure action="restart" delay="10 sec"/>
${environment}
</service>`;
}
