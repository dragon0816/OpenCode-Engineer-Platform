import { execFile } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isIP } from 'node:net';
import { createSecureContext } from 'node:tls';
import { promisify } from 'node:util';
import type { Config } from './config.ts';
import { verifyGitea } from './pin.ts';
import { forgeCommand } from './processes.ts';

const run = promisify(execFile);
const dayMs = 86_400_000;
const serverAuth = '1.3.6.1.5.5.7.3.1';

function generated(config: Config) {
  return config.cert === join(config.root, 'tls', 'certificate.pem') && config.key === join(config.root, 'tls', 'private.key');
}

function serverLeaf(config: Config, cert: X509Certificate) {
  const hostname = new URL(config.lanOrigin).hostname;
  return !cert.ca && cert.keyUsage?.length === 1 && cert.keyUsage[0] === serverAuth && cert.checkIP(config.host) &&
    (isIP(hostname) ? cert.checkIP(hostname) : cert.checkHost(hostname, { subject: 'never' })) && cert.verify(cert.publicKey);
}

export function certificateStatus(config: Config, now = Date.now()) {
  if (config.insecure) return { enabled: false };
  if (!existsSync(config.cert)) return { enabled: true, warning: 'LAN TLS certificate is missing.' };
  let cert: X509Certificate;
  try { cert = new X509Certificate(readFileSync(config.cert)); }
  catch { return { enabled: true, warning: 'Could not read the LAN TLS certificate.' }; }
  const days = (cert.validToDate.getTime() - now) / dayMs;
  const warning = generated(config) && !serverLeaf(config, cert) ?
    'The generated LAN TLS certificate does not match the configured server identity. Run kb-server cert renew.' :
    days <= 0 ? 'The LAN TLS certificate has expired.' : days <= 30 ?
      `The LAN TLS certificate expires in ${Math.ceil(days)} days. ${generated(config) ? 'Run kb-server cert renew.' : 'Replace the configured TLS files.'}` : undefined;
  return { enabled: true, expiresAt: cert.validToDate.toISOString(), fingerprint: cert.fingerprint256, warning };
}

export async function certificate(config: Config, renew = false) {
  if (renew && (config.insecure || !generated(config))) throw new Error('Renewal requires the default LAN TLS certificate paths.');
  if (!renew && existsSync(config.cert) && existsSync(config.key)) {
    if (generated(config) && !serverLeaf(config, new X509Certificate(readFileSync(config.cert)))) {
      throw new Error('The generated LAN TLS certificate does not match the configured server identity. Run kb-server cert renew.');
    }
    return;
  }
  if (!generated(config) || !renew && (existsSync(config.cert) || existsSync(config.key))) {
    throw new Error('Provide both configured TLS files or run kb-server cert renew for the default pair.');
  }
  await verifyGitea(config.binary);
  const directory = dirname(config.cert);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const staging = mkdtempSync(join(directory, 'renew-'));
  const cert = join(staging, 'server.pem');
  const key = join(staging, 'server.key');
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
    createSecureContext({ cert: pem, key: readFileSync(key) });
    renameSync(key, config.key);
    renameSync(cert, config.cert);
  } finally { rmSync(staging, { recursive: true, force: true }); }
}
