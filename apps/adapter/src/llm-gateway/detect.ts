// Finds a local LiteLLM gateway that OEP did not install, for desktop setup and the Settings button
// "Detect local gateway" (DECISIONS 2026-11-30 "Detect a hand-installed LiteLLM gateway").
// Order: the handoff file, AEP's gateway home, OEP's gateway home, a process listening on the gateway port that was
// started with `--config <dir>\litellm-config.yaml`, a scheduled task whose action runs a script in such a folder,
// then the health route alone (found without a key). Only generic signals are used; no product names.
// The key is read later from one line of the env file; nothing here reads or returns a secret value.
import { createReadStream } from 'node:fs';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, win32 } from 'node:path';
import { createInterface } from 'node:readline';
import { builtinGatewayHome, masterKeyName } from './setup-config.ts';
import type { CommandRunner } from './lan.ts';
import { powerShellPath, powerShellSwitches, runCommand } from './lan.ts';

export const defaultGatewayPort = 4000;
const loopback = (port: number) => 'http://127.0.0.1:' + port;
const healthPath = '/health/liveliness';
const defaultHealth = loopback(defaultGatewayPort) + healthPath;

const nonempty = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const fields = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : undefined;
const httpUrl = (value: unknown) => {
  if (!nonempty(value) || !/^https?:\/\//i.test(value) || /[\s\\?#\u0000-\u001f\u007f]/.test(value)) return false;
  const url = URL.parse(value);
  return Boolean(url && !url.username && !url.password);
};
const port = (value: unknown) => typeof value === 'number' && Number.isInteger(value) && value >= 1024 && value <= 65535
  ? value : undefined;

export function parseGatewayHandoff(value: unknown) {
  const handoff = fields(value);
  if (!handoff || handoff.formatVersion !== 1) return;
  const { baseUrl, healthUrl, keyFile, keyName, defaultModel, installDir, version } = handoff;
  if (!nonempty(baseUrl) || !httpUrl(baseUrl) || !nonempty(healthUrl) || !httpUrl(healthUrl) ||
    (defaultModel !== undefined && !nonempty(defaultModel)) || !nonempty(installDir) || !nonempty(version)) return;
  const endpoints = { baseUrl, healthUrl, defaultModel, installDir };
  if (keyFile === undefined && keyName === undefined) return endpoints;
  if (!nonempty(keyFile) || !/^(?:[a-z]:[\\/]|[\\/]{2}[^\\/?.][^\\/]*[\\/][^\\/]+[\\/])/i.test(keyFile) ||
      /[\u0000-\u001f]/.test(keyFile) || !nonempty(keyName) || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(keyName)) return;
  return { ...endpoints, keyFile, keyName };
}

async function readJson(path: string) {
  return JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, '')) as unknown;
}

/** Reads only the `name=` line of an env file. Other lines are never returned. */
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

export async function readHandoff(path: string) {
  try {
    const handoff = parseGatewayHandoff(await readJson(path));
    return handoff ? { handoff } : { stage: 'handoff-invalid' } as const;
  } catch (error) {
    return { stage: (error as NodeJS.ErrnoException)?.code === 'ENOENT' ? 'handoff-missing' : 'handoff-invalid' } as const;
  }
}

export async function healthy(url: string, fetchGateway: typeof fetch) {
  try {
    const response = await fetchGateway(url, { redirect: 'manual', signal: AbortSignal.timeout(3_000) });
    await response.body?.cancel().catch(() => {});
    return response.status === 200;
  } catch { return false; }
}

export function localGatewayHealth(found: FoundGateway, fetchGateway: typeof fetch) {
  const base = new URL(found.baseUrl);
  const health = new URL(found.healthUrl);
  return base.origin === health.origin && isLoopbackGateway(health)
    ? healthy(health.href, fetchGateway) : Promise.resolve(false);
}

export function isLoopbackGateway(url: URL) {
  const host = url.hostname;
  return host === 'localhost' || host === 'localhost.' || host === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(host);
}

export function sameLocalGateway(url: string | undefined, found: FoundGateway | undefined) {
  if (!url || !found) return false;
  const address = new URL(url);
  const candidate = new URL(found.baseUrl);
  return isLoopbackGateway(address) && isLoopbackGateway(candidate) &&
    address.protocol === candidate.protocol && address.port === candidate.port;
}

/** What the operating system reports about local processes, listeners and scheduled tasks. Tests pass a fake. */
export type LocalGatewaySignals = {
  processes(): Promise<{ pid: number; parentPid?: number; commandLine: string; executablePath?: string }[]>;
  listeners(): Promise<{ port: number; pid: number }[]>;
  tasks(): Promise<{ execute: string; arguments?: string; workingDirectory?: string }[]>;
};

/** Gateway homes checked after the handoff file: AEP's built-in gateway, then OEP's own, then local signals. */
export type GatewayHomes = { aep?: string; oep?: string; signals?: LocalGatewaySignals };

export function gatewayHomes(env: NodeJS.ProcessEnv = process.env): GatewayHomes {
  const isolated = Boolean(env.NODE_TEST_CONTEXT);
  return { aep: !isolated && env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'AgenticEngineeringPlatform', 'gateway') : undefined,
    oep: builtinGatewayHome(env), ...(process.platform === 'win32' && !isolated && { signals: windowsGatewaySignals() }) };
}

export type FoundGateway = {
  source: 'handoff' | 'aep' | 'oep' | 'process' | 'task' | 'health'; baseUrl: string; healthUrl: string; keyFile?: string;
  keyName?: string; defaultModel?: string; installDir?: string;
};

const isFile = async (path: string) => Boolean((await stat(path).catch(() => undefined))?.isFile());

/** The gateway's configured port and, for clients of other gateways, its key reference. */
async function homeGateway(home: string, source: 'aep' | 'oep'): Promise<FoundGateway | undefined> {
  let settings: Record<string, unknown> = {};
  try {
    const saved = fields(await readJson(join(home, 'gateway.json')));
    if (source === 'oep' && (!saved || saved.port !== undefined && !port(saved.port))) return;
    settings = saved ?? {};
  }
  catch { if (source === 'oep') return; }
  const custom = settings.secrets_file;
  const keyFile = nonempty(custom) && isAbsolute(custom) && !/[\u0000-\u001f]/.test(custom) ? custom : join(home, 'gateway.env');
  if (source !== 'oep' && !await isFile(keyFile)) return;
  const baseUrl = loopback(port(settings.port) ?? defaultGatewayPort);
  return { source, baseUrl, healthUrl: baseUrl + healthPath, installDir: home, keyFile, keyName: masterKeyName,
    ...(nonempty(settings.default_model) && { defaultModel: settings.default_model }) };
}

export function findBuiltinGateway(home?: string) {
  return home ? homeGateway(home, 'oep') : undefined;
}

export async function builtinGatewayConnection(home?: string) {
  const found = await findBuiltinGateway(home);
  return { url: found && new URL('/v1', found.baseUrl).href, key: '' };
}

const keyPath = (path?: string) => path && win32.normalize(path).toLowerCase();

export async function isBuiltinHandoff(found: FoundGateway, home?: string) {
  if (found.source === 'oep') return true;
  if (found.source !== 'handoff') return false;
  const builtin = await findBuiltinGateway(home);
  return Boolean(builtin && (found.installDir && keyPath(found.installDir) === keyPath(builtin.installDir) ||
    found.keyFile && keyPath(found.keyFile) === keyPath(builtin.keyFile)) &&
    new URL(found.baseUrl).origin === new URL(builtin.baseUrl).origin);
}

const absoluteWindows = (value: string) => /^[a-z]:[\\/]/i.test(value) && !/[\u0000-\u001f"*?<>|]/.test(value.slice(2));

/** The `--config` value of a command line when it names `litellm-config.yaml` by absolute path. */
export function litellmConfigPath(commandLine: string) {
  const match = /(?:^|\s)--config(?:\s+|=)(?:"([^"]+)"|'([^']+)'|(\S+))/i.exec(commandLine);
  const value = match?.[1] ?? match?.[2] ?? match?.[3];
  return value && absoluteWindows(value) && /[\\/]litellm-config\.yaml$/i.test(value) ? value : undefined;
}

/**
 * A relative `--config litellm-config.yaml` (e.g. `python gateway.py --config litellm-config.yaml`) resolved against the
 * folder that holds the process's virtual environment (`<folder>\.venv\Scripts\python.exe`).
 */
export function relativeLitellmConfig(commandLine: string, executablePath?: string) {
  const match = /(?:^|\s)--config(?:\s+|=)(?:"([^"]+)"|'([^']+)'|(\S+))/i.exec(commandLine);
  const value = match?.[1] ?? match?.[2] ?? match?.[3];
  if (!value || absoluteWindows(value) || !/^(?:\.[\\/])?litellm-config\.yaml$/i.test(value)) return undefined;
  if (!executablePath || !absoluteWindows(executablePath)) return undefined;
  const scripts = win32.dirname(executablePath);
  const venv = /^(?:\.?venv|env)$/i.test(win32.basename(win32.dirname(scripts))) && /^scripts$/i.test(win32.basename(scripts))
    ? win32.dirname(win32.dirname(scripts)) : undefined;
  return venv ? win32.join(venv, 'litellm-config.yaml') : undefined;
}

export function litellmPort(commandLine: string) {
  const match = /(?:^|\s)--port(?:\s+|=)["']?(\d{2,5})["']?(?:\s|$)/i.exec(commandLine);
  return match ? port(Number(match[1])) : undefined;
}

/** A folder with both `litellm-config.yaml` and `.env`: a hand-installed LiteLLM gateway. */
async function gatewayFolder(folder: string) {
  return await isFile(join(folder, 'litellm-config.yaml')) && await isFile(join(folder, '.env'));
}

function folderGateway(source: 'process' | 'task', folder: string, listenPort: number): FoundGateway {
  const baseUrl = loopback(listenPort);
  return { source, baseUrl, healthUrl: baseUrl + healthPath, keyFile: join(folder, '.env'), keyName: masterKeyName, installDir: folder };
}

type AcceptGateway = (found: FoundGateway) => boolean | Promise<boolean>;

async function processGateway(signals: LocalGatewaySignals, accept: AcceptGateway): Promise<FoundGateway | undefined> {
  const [processes, listeners] = await Promise.all([signals.processes(), signals.listeners()]);
  const byPid = new Map(processes.map(item => [item.pid, item]));
  for (const item of processes) {
    const config = litellmConfigPath(item.commandLine) ?? relativeLitellmConfig(item.commandLine, item.executablePath);
    if (!config) continue;
    const wanted = litellmPort(item.commandLine) ?? defaultGatewayPort;
    // The listener is the process itself, a worker it started, or the launcher that started it.
    const listening = listeners.some(({ port: listenPort, pid }) => listenPort === wanted &&
      (pid === item.pid || byPid.get(pid)?.parentPid === item.pid || item.parentPid === pid));
    const folder = win32.dirname(config);
    const found = folderGateway('process', folder, wanted);
    if (listening && await gatewayFolder(folder) && await accept(found)) return found;
  }
}

/** Absolute script paths named by a scheduled task action. */
export function taskScriptFolders(action: { execute: string; arguments?: string; workingDirectory?: string }) {
  const text = [action.execute, action.arguments ?? ''].join(' ');
  const folders = new Set<string>();
  for (const match of text.matchAll(/"([a-z]:[\\/][^"]+?\.(?:ps1|py|pyw|cmd|bat|vbs))"|([a-z]:[\\/]\S+?\.(?:ps1|py|pyw|cmd|bat|vbs))(?=\s|$)/gi)) {
    const path = match[1] ?? match[2];
    if (absoluteWindows(path)) folders.add(win32.dirname(path));
  }
  if (action.workingDirectory && absoluteWindows(action.workingDirectory.replace(/^"|"$/g, ''))) {
    folders.add(action.workingDirectory.replace(/^"|"$/g, '').replace(/[\\/]$/, ''));
  }
  return [...folders];
}

async function taskGateway(signals: LocalGatewaySignals, accept: AcceptGateway): Promise<FoundGateway | undefined> {
  for (const action of await signals.tasks()) {
    for (const folder of taskScriptFolders(action)) {
      const found = folderGateway('task', folder, litellmPort(action.arguments ?? '') ?? defaultGatewayPort);
      if (await gatewayFolder(folder) && await accept(found)) return found;
    }
  }
}

/**
 * The detection order of DECISIONS 2026-11-30: the handoff file, AEP's gateway home, OEP's gateway home, a local
 * LiteLLM process or scheduled task, then the health route on port 4000 (which finds a gateway without its key).
 */
export async function findGateway(handoffPath: string, homes: GatewayHomes, fetchGateway: typeof fetch = fetch, probe = true,
  accept: AcceptGateway = () => true):
  Promise<{ found?: FoundGateway; handoffStage?: 'handoff-missing' | 'handoff-invalid' }> {
  const { handoff, stage } = await readHandoff(handoffPath);
  if (handoff) {
    const found = { source: 'handoff', ...handoff } as const;
    if (await accept(found)) return { found };
  }
  for (const [source, home] of [['aep', homes.aep], ['oep', homes.oep]] as const) {
    const found = home ? await homeGateway(home, source) : undefined;
    if (found && await accept(found)) return { found, handoffStage: stage };
  }
  if (homes.signals) {
    // Operating system queries fail soft: a missing cmdlet or a timeout means "not found here".
    const found = await processGateway(homes.signals, accept).catch(() => undefined) ??
      await taskGateway(homes.signals, accept).catch(() => undefined);
    if (found) return { found, handoffStage: stage };
  }
  const health = { source: 'health', baseUrl: loopback(defaultGatewayPort), healthUrl: defaultHealth, keyName: masterKeyName } as const;
  if (probe && await accept(health) && await healthy(defaultHealth, fetchGateway)) {
    return { found: health, handoffStage: stage };
  }
  return { handoffStage: stage };
}

export async function findOtherLocalGateway(path: string, homes: GatewayHomes, fetchGateway = fetch) {
  const builtin = await findBuiltinGateway(homes.oep);
  return findGateway(path, homes, fetchGateway, true, async found => {
    if (!isLoopbackGateway(new URL(found.baseUrl)) || sameLocalGateway(found.baseUrl, builtin)) return false;
    return found.source === 'health' || await localGatewayHealth(found, fetchGateway);
  });
}

/**
 * Records a gateway found by its process or scheduled task as a handoff file, so later upgrades find it directly.
 * The file holds no secret. An existing valid handoff file is kept.
 */
export async function writeDetectedHandoff(path: string, found: FoundGateway, replaceBuiltinHome?: string) {
  if (found.source !== 'process' && found.source !== 'task' || !found.keyFile || !found.installDir) return false;
  const { handoff } = await readHandoff(path);
  if (handoff && (!replaceBuiltinHome || !await isBuiltinHandoff({ ...handoff, source: 'handoff' }, replaceBuiltinHome))) return false;
  try {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, JSON.stringify({ formatVersion: 1, baseUrl: found.baseUrl, healthUrl: found.healthUrl,
      keyFile: found.keyFile, keyName: found.keyName, installDir: found.installDir, version: 'detected' }, null, 2) + '\n');
    return true;
  } catch { return false; }
}

const signalScript = [
  "$ErrorActionPreference = 'SilentlyContinue'",
  "$processes = @(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'litellm-config\\.yaml' } |",
  '  ForEach-Object { @{ pid = [int]$_.ProcessId; parentPid = [int]$_.ParentProcessId; commandLine = [string]$_.CommandLine; executablePath = [string]$_.ExecutablePath } })',
  '$listeners = @(Get-NetTCPConnection -State Listen | Where-Object { $_.LocalAddress -in @(\'127.0.0.1\', \'0.0.0.0\', \'::\', \'::1\') } |',
  '  ForEach-Object { @{ port = [int]$_.LocalPort; pid = [int]$_.OwningProcess } })',
  '$tasks = @(Get-ScheduledTask | ForEach-Object { $_.Actions } | Where-Object { $_.Execute } |',
  '  ForEach-Object { @{ execute = [string]$_.Execute; arguments = [string]$_.Arguments; workingDirectory = [string]$_.WorkingDirectory } })',
  '@{ processes = $processes; listeners = $listeners; tasks = $tasks } | ConvertTo-Json -Depth 4 -Compress',
].join('\n');

/** One read-only PowerShell query for the three signals, run once per detection and only when first needed. */
export function windowsGatewaySignals(run: CommandRunner = argv => runCommand(argv, 30_000)): LocalGatewaySignals {
  let pending: Promise<{ processes: unknown[]; listeners: unknown[]; tasks: unknown[] }> | undefined;
  const list = (value: unknown) => Array.isArray(value) ? value : value ? [value] : [];
  const read = () => pending ??= run([powerShellPath(), ...powerShellSwitches, '-Command', signalScript]).then(({ stdout }) => {
    const parsed = fields(JSON.parse(stdout.trim() || '{}')) ?? {};
    return { processes: list(parsed.processes), listeners: list(parsed.listeners), tasks: list(parsed.tasks) };
  });
  const text = (value: unknown) => typeof value === 'string' ? value : '';
  const number = (value: unknown) => typeof value === 'number' && Number.isInteger(value) ? value : -1;
  return {
    processes: async () => (await read()).processes.map(fields).filter(Boolean)
      .map(item => ({ pid: number(item!.pid), parentPid: number(item!.parentPid), commandLine: text(item!.commandLine),
        executablePath: text(item!.executablePath) || undefined })),
    listeners: async () => (await read()).listeners.map(fields).filter(Boolean)
      .map(item => ({ port: number(item!.port), pid: number(item!.pid) })),
    tasks: async () => (await read()).tasks.map(fields).filter(Boolean)
      .map(item => ({ execute: text(item!.execute), arguments: text(item!.arguments), workingDirectory: text(item!.workingDirectory) })),
  };
}
