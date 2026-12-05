import { execFile } from 'node:child_process';
import { createPrivateKey, X509Certificate } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { isIP } from 'node:net';
import { createSecureContext } from 'node:tls';
import { promisify } from 'node:util';
import type { Config } from './config.ts';
import { verifyGitea } from './pin.ts';
import { forgeCommand } from './processes.ts';

const run = promisify(execFile);
const dayMs = 86_400_000;
const serverAuth = '1.3.6.1.5.5.7.3.1';
const versionName = /^pair-[a-zA-Z0-9]{6}$/;
const mismatch = 'The LAN TLS certificate and private key do not match. Run kb-server cert renew for the default pair, or replace the configured TLS files.';

function generated(config: Config) {
  return config.cert === join(config.root, 'tls', 'certificate.pem') && config.key === join(config.root, 'tls', 'private.key');
}

function certificatePaths(config: Config) {
  if (!generated(config)) return config;
  const directory = dirname(config.cert);
  let version: string;
  try { version = readFileSync(join(directory, 'current'), 'utf8').trim(); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return config;
    throw error;
  }
  if (!versionName.test(version)) throw new Error('Invalid LAN TLS pair selection. Run kb-server cert renew.');
  return { cert: join(directory, version, 'certificate.pem'), key: join(directory, version, 'private.key') };
}

function matches(cert: X509Certificate, key: Buffer) {
  try { return cert.checkPrivateKey(createPrivateKey(key)); }
  catch { return false; }
}

function serverLeaf(config: Config, cert: X509Certificate) {
  const hostname = new URL(config.lanOrigin).hostname;
  return !cert.ca && cert.keyUsage?.length === 1 && cert.keyUsage[0] === serverAuth && cert.checkIP(config.host) &&
    (isIP(hostname) ? cert.checkIP(hostname) : cert.checkHost(hostname, { subject: 'never' })) && cert.verify(cert.publicKey);
}

export function certificateStatus(config: Config, now = Date.now()) {
  if (config.insecure) return { enabled: false };
  let paths;
  try { paths = certificatePaths(config); }
  catch { return { enabled: true, warning: 'Could not select the LAN TLS pair. Run kb-server cert renew.' }; }
  if (!existsSync(paths.cert)) return { enabled: true, warning: 'LAN TLS certificate is missing.' };
  let cert: X509Certificate;
  try { cert = new X509Certificate(readFileSync(paths.cert)); }
  catch { return { enabled: true, warning: 'Could not read the LAN TLS certificate.' }; }
  const days = (cert.validToDate.getTime() - now) / dayMs;
  let validKey = false;
  try { validKey = matches(cert, readFileSync(paths.key)); }
  catch { /* Report unavailable keys with the same recovery instructions. */ }
  const warning = !validKey ? mismatch :
    generated(config) && !serverLeaf(config, cert) ?
    'The generated LAN TLS certificate does not match the configured server identity. Run kb-server cert renew.' :
    days <= 0 ? 'The LAN TLS certificate has expired.' : days <= 30 ?
      `The LAN TLS certificate expires in ${Math.ceil(days)} days. ${generated(config) ? 'Run kb-server cert renew.' : 'Replace the configured TLS files.'}` : undefined;
  return { enabled: true, certificatePath: paths.cert, expiresAt: cert.validToDate.toISOString(), fingerprint: cert.fingerprint256, warning };
}

export async function certificate(config: Config, renew = false) {
  if (renew && (config.insecure || !generated(config))) throw new Error('Renewal requires the default LAN TLS certificate paths.');
  const paths = renew ? config : certificatePaths(config);
  const hasCert = existsSync(paths.cert);
  const hasKey = existsSync(paths.key);
  if (!renew && hasCert && hasKey) {
    const cert = readFileSync(paths.cert);
    const key = readFileSync(paths.key);
    const leaf = new X509Certificate(cert);
    if (!matches(leaf, key)) throw new Error(mismatch);
    if (generated(config) && !serverLeaf(config, leaf)) {
      throw new Error('The generated LAN TLS certificate does not match the configured server identity. Run kb-server cert renew.');
    }
    return { cert, key };
  }
  if (!generated(config) || !renew && (hasCert || hasKey || paths !== config)) {
    throw new Error('Provide both configured TLS files or run kb-server cert renew for the default pair.');
  }
  await verifyGitea(config.binary);
  const directory = dirname(config.cert);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const staging = mkdtempSync(join(directory, 'pair-'));
  const cert = join(staging, 'certificate.pem');
  const key = join(staging, 'private.key');
  const version = basename(staging);
  const next = join(directory, version + '.next');
  let selected = false;
  try {
    const hostname = new URL(config.lanOrigin).hostname;
    const hosts = [...new Set([hostname, config.host])].join(',');
    const command = forgeCommand(config.binary, ['--work-path', staging, 'cert', '--host', hosts, '--out', cert, '--keyout', key]);
    await run(command.file, command.args, {
      cwd: staging, windowsHide: true, timeout: 30_000,
    });
    const pem = readFileSync(cert);
    const leaf = new X509Certificate(pem);
    if (!serverLeaf(config, leaf)) {
      throw new Error('Gitea did not generate a LAN server-only certificate for the configured addresses.');
    }
    const privateKey = readFileSync(key);
    if (!matches(leaf, privateKey)) throw new Error(mismatch);
    createSecureContext({ cert: pem, key: privateKey });
    let previous: string | undefined;
    try { previous = basename(dirname(certificatePaths(config).cert)); }
    catch { /* Renewal can replace a damaged selector. */ }
    // Windows cannot atomically replace a nonempty directory. Replace the file that selects the entire pair.
    writeFileSync(next, version + '\n', { mode: 0o600, flag: 'wx', flush: true });
    renameSync(next, join(directory, 'current'));
    selected = true;
    for (const name of readdirSync(directory)) {
      if (name !== version && name !== previous && versionName.test(name)) {
        try { rmSync(join(directory, name), { recursive: true, force: true }); }
        catch { /* If a reader holds an old file open, retry cleanup at the next renewal. */ }
      }
    }
    return { cert: pem, key: privateKey };
  } finally {
    if (!selected) {
      rmSync(next, { force: true });
      rmSync(staging, { recursive: true, force: true });
    }
  }
}
