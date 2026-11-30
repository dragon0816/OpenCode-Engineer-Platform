import { spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { gatewaySetup } from '../../apps/adapter/src/http/gateway-setup.ts';
import { gatewayCredentialEnvironment } from '../../apps/adapter/src/opencode/gateway.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import type { GatewayHandoffStage } from '../../packages/contracts/src/gateway-handoff.ts';
import { gatewayHandoffStage } from '../../packages/contracts/src/gateway-handoff.ts';

const defaultHealth = 'http://127.0.0.1:4000/health/liveliness';
const installerTimeout = 600_000;

const nonempty = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const fields = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : undefined;
const httpUrl = (value: unknown) => {
  if (!nonempty(value) || !/^https?:\/\//i.test(value) || /[\s\\?#\u0000-\u001f\u007f]/.test(value)) return false;
  const url = URL.parse(value);
  return Boolean(url && !url.username && !url.password);
};
const fileName = (value: string) => /^[^\\/:"*?<>|\u0000-\u001f]+$/.test(value) && !/[ .]$/.test(value) &&
  !/^(CON|CONIN\$|CONOUT\$|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(\.|$)/i.test(value);

export function parseGatewayManifest(value: unknown) {
  const pack = fields(value);
  if (!pack || pack.formatVersion !== 1) return;
  const { name, version, archive, sha256, installer, installerArgs, defaultInstallDir, healthUrl } = pack;
  if (!nonempty(name) || !nonempty(version) || !nonempty(defaultInstallDir) ||
    !nonempty(archive) || !fileName(archive) || !/\.zip$/i.test(archive) ||
    !nonempty(sha256) || !/^[a-f0-9]{64}$/i.test(sha256) ||
    !nonempty(installer) || !installer.split(/[\\/]/).every(fileName) || !/\.ps1$/i.test(installer) ||
    !Array.isArray(installerArgs) || !installerArgs.every(arg => typeof arg === 'string' && !arg.includes('\0')) ||
    !nonempty(healthUrl) || !httpUrl(healthUrl)) return;
  return { archive, sha256, installer, installerArgs: installerArgs as string[] };
}

export function parseGatewayHandoff(value: unknown) {
  const handoff = fields(value);
  if (!handoff || handoff.formatVersion !== 1) return;
  const { baseUrl, healthUrl, keyFile, keyName, defaultModel, installDir, version } = handoff;
  if (!nonempty(baseUrl) || !httpUrl(baseUrl) || !nonempty(healthUrl) || !httpUrl(healthUrl) ||
    !nonempty(keyFile) || !/^(?:[a-z]:[\\/]|[\\/]{2}[^\\/?.][^\\/]*[\\/][^\\/]+[\\/])/i.test(keyFile) ||
    /[\u0000-\u001f]/.test(keyFile) || !nonempty(keyName) || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(keyName) ||
    (defaultModel !== undefined && !nonempty(defaultModel)) || !nonempty(installDir) || !nonempty(version)) return;
  return { baseUrl, healthUrl, keyFile, keyName, defaultModel };
}

async function readJson(path: string) {
  return JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, '')) as unknown;
}

export async function readGatewayKey(path: string, name: string) {
  if (!(await stat(path)).isFile()) return;
  const input = createReadStream(path, { encoding: 'utf8' });
  const lines = createInterface({ input, crlfDelay: Infinity });
  const prefix = name + '=';
  try {
    for await (const line of lines) {
      const text = line.replace(/^\uFEFF/, '');
      if (!text.startsWith(prefix)) continue;
      const value = text.slice(prefix.length).trim();
      return /^(['"]).*\1$/.test(value) ? value.slice(1, -1) : value;
    }
  } finally {
    lines.close();
    input.destroy();
  }
}

async function readHandoff(path: string) {
  try {
    const handoff = parseGatewayHandoff(await readJson(path));
    return handoff ? { handoff } : { stage: 'handoff-invalid' } as const;
  } catch (error) {
    return { stage: (error as NodeJS.ErrnoException)?.code === 'ENOENT' ? 'handoff-missing' : 'handoff-invalid' } as const;
  }
}

async function healthy(url: string, fetchGateway: typeof fetch) {
  try {
    const response = await fetchGateway(url, { redirect: 'manual', signal: AbortSignal.timeout(3_000) });
    await response.body?.cancel().catch(() => {});
    return response.status === 200;
  } catch { return false; }
}

export function gatewayInstallerExit(code: number | null): GatewayHandoffStage {
  switch (code) {
    case 0: return 'installer-ok';
    case 10: return 'sign-in-pending';
    case 20: return 'health-failed';
    case 30: return 'copy-failed';
    case 40: return 'port-busy';
    default: return 'installer-other';
  }
}

function runPowerShell(script: string, args: string[], cwd: string) {
  const powershell = join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  return new Promise<number | 'timeout' | null>(resolve => {
    const child = spawn(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, ...args],
      { cwd, windowsHide: true, stdio: 'ignore' });
    let timedOut = false;
    const deadline = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, installerTimeout);
    child.once('close', code => {
      clearTimeout(deadline);
      resolve(timedOut ? 'timeout' : code);
    });
    child.once('error', () => {
      clearTimeout(deadline);
      resolve(timedOut ? 'timeout' : null);
    });
  });
}

export async function prepareGateway(setupDir: string, handoffPath: string, fetchGateway = fetch): Promise<GatewayHandoffStage> {
  const { handoff } = await readHandoff(handoffPath);
  if (await healthy(handoff?.healthUrl ?? defaultHealth, fetchGateway) || handoff) return 'detected';
  let pack;
  try { pack = parseGatewayManifest(await readJson(join(setupDir, 'oep-gateway-pack.json'))); }
  catch (error) { return (error as NodeJS.ErrnoException)?.code === 'ENOENT' ? 'pack-absent' : 'pack-invalid'; }
  if (!pack) return 'pack-invalid';

  const scratch = await mkdtemp(join(tmpdir(), 'oep-gw-'));
  try {
    const expand = fileURLToPath(new URL('./Expand-OEPGatewayPack.ps1', import.meta.url));
    const unpacked = await runPowerShell(expand, [join(setupDir, pack.archive), pack.sha256, scratch], scratch);
    if (unpacked !== 0) return unpacked === 11 ? 'pack-hash-mismatch' : 'pack-extract-failed';
    const script = join(scratch, ...pack.installer.split(/[\\/]/));
    if (!(await stat(script).catch(() => undefined))?.isFile()) return 'installer-missing';
    const code = await runPowerShell(script, pack.installerArgs, scratch);
    return code === 'timeout' ? 'installer-timeout' : gatewayInstallerExit(code);
  } finally { await rm(scratch, { recursive: true, force: true }).catch(() => {}); }
}

export async function applyGatewayHandoff(dataRoot: string, path: string, prepared: GatewayHandoffStage,
  credentials = gatewayCredentialEnvironment, fetchGateway = fetch): Promise<GatewayHandoffStage> {
  if (prepared === 'sign-in-pending') return prepared;
  const { handoff, stage } = await readHandoff(path);
  if (!handoff) {
    return stage === 'handoff-invalid' || prepared === 'detected' || prepared === 'installer-ok' ? stage : prepared;
  }
  let key;
  try { key = await readGatewayKey(handoff.keyFile, handoff.keyName); }
  catch { return 'key-unavailable'; }
  if (!key) return 'key-unavailable';
  try {
    const web = join(dataRoot, 'web');
    await mkdir(web, { recursive: true });
    const store = new WebStore(join(web, 'web.sqlite'));
    try {
      return await gatewaySetup(store, credentials, fetchGateway).applyHandoff({
        url: handoff.baseUrl, key, defaultModel: handoff.defaultModel,
      });
    } finally { store.close(); }
  } catch { return 'settings-failed'; }
}

if (import.meta.main) {
  const [action, location, prior] = process.argv.slice(2);
  try {
    const path = join(process.env.LOCALAPPDATA!, 'oep-gateway', 'handoff.json');
    const prepared = prior && gatewayHandoffStage(prior);
    const result = action === 'prepare' ? await prepareGateway(location, path)
      : action === 'apply' && prepared ? await applyGatewayHandoff(location, path, prepared) : 'settings-failed';
    console.log(result);
  } catch { console.log(action === 'prepare' ? 'installer-other' : 'settings-failed'); }
}
