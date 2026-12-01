import { readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { defaultGatewayPort } from './setup-config.ts';

export function validGatewayPort(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1024 && value <= 65535;
}

export async function builtinGatewayPort(home: string) {
  try {
    const settings = JSON.parse((await readFile(join(home, 'gateway.json'), 'utf8')).replace(/^\uFEFF/, ''));
    return validGatewayPort(settings?.port) ? settings.port as number : undefined;
  } catch { return undefined; }
}

/** Check the IPv4 wildcard so a listener on a LAN interface also reserves its port. */
function portAvailable(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const server = createServer();
    server.once('error', () => resolve(false));
    server.listen({ port, host: '0.0.0.0', exclusive: true }, () => server.close(error => resolve(!error)));
  });
}

export async function chooseGatewayPort(preferred = defaultGatewayPort, available = portAvailable) {
  if (await available(preferred)) return preferred;
  for (let port = 4100; port <= 4199; port++) {
    if (port !== preferred && await available(port)) return port;
  }
}
