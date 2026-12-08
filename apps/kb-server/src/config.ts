import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { join, resolve } from 'node:path';
import { marketplaceAudience, normalizeFingerprint } from '../../../packages/contracts/src/kb-server.ts';

export const loopback = '127.0.0.1';
export const org = 'oep-kbs';
export const gitBodyLimit = 95_000_000;
export const objectLimit = 64 * 1024 * 1024;
export const idPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
export const oidPattern = /^[a-f0-9]{40}$/;
export const memberPattern = /^[a-z][a-z0-9-]{1,38}$/;
export const emptyOid = '0'.repeat(40);
export const randomSecret = () => randomBytes(32).toString('hex');

export type Config = ReturnType<typeof loadConfig>;

function port(value: string | undefined, fallback: number) {
  if (value === undefined) return fallback;
  const number = Number(value);
  if (!/^\d+$/.test(value) || number < 1 || number > 65535) throw new Error('Invalid KB server port.');
  return number;
}

function origin(value: string, insecure = false) {
  const url = new URL(value);
  if (url.username || url.password || url.href !== url.origin + '/' ||
      (url.protocol !== 'https:' && !(insecure && url.protocol === 'http:' && url.hostname === loopback))) {
    throw new Error('Configure a credential-free HTTPS origin with no path.');
  }
  return url.origin;
}

export function loadConfig(env = process.env) {
  if (!env.OEP_KB_ROOT) throw new Error('Set OEP_KB_ROOT to a dedicated private server directory.');
  const root = resolve(env.OEP_KB_ROOT);
  const host = env.OEP_KB_LAN_HOST ?? loopback;
  if (isIP(host) !== 4 || host === '0.0.0.0') throw new Error('Set a specific LAN IPv4 address or use loopback.');
  const apiPort = port(env.OEP_KB_LAN_PORT, 3180);
  const forgePort = port(env.OEP_KB_GITEA_PORT, 3181);
  const internalPort = port(env.OEP_KB_INTERNAL_PORT, 3182);
  const tunnelPort = env.OEP_KB_TUNNEL_PORT ? port(env.OEP_KB_TUNNEL_PORT, 3183) : undefined;
  const ports = [apiPort, forgePort, internalPort, ...(tunnelPort ? [tunnelPort] : [])];
  if (new Set(ports).size !== ports.length) throw new Error('KB server listeners need distinct ports.');
  const insecure = env.OEP_KB_INSECURE_LOOPBACK === '1' && host === loopback;
  const lanOrigin = origin(env.OEP_KB_LAN_ORIGIN ?? `${insecure ? 'http' : 'https'}://${host}:${apiPort}`, insecure);
  const quick = env.OEP_KB_QUICK_TUNNEL === '1';
  const tunnelOrigin = env.OEP_KB_TUNNEL_ORIGIN && origin(env.OEP_KB_TUNNEL_ORIGIN);
  if (tunnelPort && (quick === Boolean(tunnelOrigin) || tunnelOrigin === lanOrigin)) {
    throw new Error('Set a separate HTTPS tunnel origin or enable quick tunnel mode.');
  }
  if (!tunnelPort && (quick || tunnelOrigin)) throw new Error('Set OEP_KB_TUNNEL_PORT to enable tunnel ingress.');
  // Members sign in with their Marketplace account. The KB server checks each sign-in against this origin.
  const marketplaceOrigin = env.OEP_KB_MARKETPLACE_ORIGIN ? origin(env.OEP_KB_MARKETPLACE_ORIGIN, insecure) : undefined;
  const marketplaceFingerprint = env.OEP_KB_MARKETPLACE_FINGERPRINT ? normalizeFingerprint(env.OEP_KB_MARKETPLACE_FINGERPRINT) : undefined;
  if (env.OEP_KB_MARKETPLACE_FINGERPRINT && !marketplaceFingerprint) {
    throw new Error('Set OEP_KB_MARKETPLACE_FINGERPRINT to the SHA-256 fingerprint of the Marketplace certificate.');
  }
  if (marketplaceFingerprint && !marketplaceOrigin?.startsWith('https:')) {
    throw new Error('OEP_KB_MARKETPLACE_FINGERPRINT needs an HTTPS OEP_KB_MARKETPLACE_ORIGIN.');
  }
  // Marketplace tickets are bound to these origins, so each must be one the Marketplace accepts as an audience.
  if (marketplaceOrigin) {
    for (const [name, value] of [['OEP_KB_LAN_ORIGIN', lanOrigin], ['OEP_KB_TUNNEL_ORIGIN', tunnelOrigin]] as const) {
      if (value && !marketplaceAudience(value)) {
        throw new Error(name + ' cannot be used for Marketplace sign-in: use https://<host name or IP>[:port] with letters, digits, ' +
          'hyphens and dots only.');
      }
    }
  }
  const forgeDir = join(root, 'g');
  return { root, host, apiPort, forgePort, internalPort, tunnelPort, lanOrigin, tunnelOrigin, quick, insecure,
    marketplaceOrigin, marketplaceFingerprint,
    serviceAccount: env.OEP_KB_SERVICE_ACCOUNT,
    forgeDir, repoDir: join(forgeDir, 'repos'), stateFile: join(root, 'oep.sqlite'),
    binary: resolve(env.OEP_KB_GITEA ?? join(root, 'bin', 'gitea.exe')), ini: join(forgeDir, 'app.ini'),
    forgeOrigin: `http://${loopback}:${forgePort}`, internalOrigin: `http://${loopback}:${internalPort}`,
    cert: env.OEP_KB_TLS_CERT ?? join(root, 'tls', 'certificate.pem'),
    key: env.OEP_KB_TLS_KEY ?? join(root, 'tls', 'private.key'),
  };
}

export type Secrets = { admin: string; control: string; hook: string; forgeInternal: string; jwt: string; key: string };

export function readSecrets(config: Config): Secrets {
  return JSON.parse(readFileSync(join(config.root, 'secrets.json'), 'utf8')) as Secrets;
}

export function writeNewSecrets(config: Config) {
  mkdirSync(config.root, { recursive: true, mode: 0o700 });
  const file = join(config.root, 'secrets.json');
  if (!existsSync(file)) {
    const secrets: Secrets = { admin: '', control: randomSecret(), hook: randomSecret(),
      forgeInternal: randomSecret(), jwt: randomSecret(), key: randomSecret() };
    writeFileSync(file, JSON.stringify(secrets), { flag: 'wx', mode: 0o600 });
  }
  return readSecrets(config);
}
