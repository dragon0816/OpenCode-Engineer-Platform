import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createConnection, createServer } from 'node:net';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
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

const loopback = '127.0.0.1';

async function windowsOccupiedPorts() {
  try {
    const netstat = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'netstat.exe');
    const { stdout } = await promisify(execFile)(netstat, ['-a', '-n', '-q'], { windowsHide: true, timeout: 5_000 });
    // Bound and listening TCP endpoints have no peer. Match the numeric endpoint so the check
    // also works with localized state labels and does not reject connections in TIME_WAIT.
    const unconnected = /^\s*TCP\s+\S+:(\d+)\s+(?:0\.0\.0\.0|\[::\]):0\s+\S+/gm;
    return new Set(Array.from(stdout.matchAll(unconnected), ([, port]) => Number(port)));
  } catch { return undefined; }
}

function connectionRefused(host: string, port: number): Promise<boolean> {
  return new Promise(resolve => {
    const socket = createConnection({ host, port });
    const finish = (refused: boolean) => { socket.destroy(); resolve(refused); };
    socket.once('connect', () => finish(false));
    socket.once('error', (error: NodeJS.ErrnoException) => finish(error.code === 'ECONNREFUSED'));
    socket.setTimeout(2_500, () => finish(false));
  });
}

async function gatewayPortProbe() {
  // Windows can permit a loopback bind over a wildcard listener. Inspect the TCP table first to
  // account for LAN-only or firewall-filtered sockets without having to bind or dial their addresses.
  const occupied = process.platform === 'win32' ? await windowsOccupiedPorts() : undefined;
  const hosts = new Set([loopback]);
  if (!occupied) {
    for (const addresses of Object.values(networkInterfaces())) {
      for (const address of addresses ?? []) {
        if (address.family === 'IPv4') hosts.add(address.address);
      }
    }
  }
  return async (port: number): Promise<boolean> => {
    if (occupied?.has(port)) return false;
    const refused = await Promise.all([...hosts].map(host => connectionRefused(host, port)));
    if (!refused.every(Boolean)) return false;
    return new Promise(resolve => {
      const server = createServer(socket => socket.destroy());
      server.once('error', () => resolve(false));
      server.listen({ port, host: loopback, exclusive: true }, () => server.close(error => resolve(!error)));
    });
  };
}

export async function chooseGatewayPort(preferred = defaultGatewayPort, available?: (port: number) => Promise<boolean>) {
  available ??= await gatewayPortProbe();
  if (await available(preferred)) return preferred;
  for (let port = 4100; port <= 4199; port++) {
    if (port !== preferred && await available(port)) return port;
  }
}
