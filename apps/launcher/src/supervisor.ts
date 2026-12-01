import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes } from 'node:crypto';
import { skillDiscovery } from '../../adapter/src/runs/capability-library.ts';
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import type { startLoopbackMcp } from '../../adapter/src/opencode/loopback-mcp.ts';
import { delimiter, dirname, join } from 'node:path';
import { openCodeEndpoint } from '../../adapter/src/opencode/client.ts';
import { providerID } from '../../adapter/src/opencode/gateway.ts';
import { atRepo, repo, sha256 } from './paths.ts';
import { startJob } from './job-object.ts';
import { pause, retryReadiness } from '../../../scripts/phase0/probe-http.ts';
import { redactFields } from '../../../scripts/phase0/probe-redaction.ts';
import { StartupFailure, atStartupStage } from './startup-failure.ts';


const pin = () => JSON.parse(readFileSync(atRepo('config/opencode.pin.json'), 'utf8'));
const execVersion = promisify(execFile);
export type Supervisor = Awaited<ReturnType<typeof supervise>>;

async function freePort() {
  const socket = createServer();
  await new Promise<void>((resolve, reject) => socket.once('error', reject).listen(0, '127.0.0.1', resolve));
  const { port } = socket.address() as AddressInfo;
  await new Promise<void>((resolve, reject) => socket.close((error) => error ? reject(error) : resolve()));
  return port;
}

type McpRegistration = { name: string; config: Awaited<ReturnType<typeof startLoopbackMcp>>['config'] };

function config(relay: { baseURL: string; key: string }, aliases: readonly string[], web: boolean, mcp?: McpRegistration) {
  const template = JSON.parse(readFileSync(atRepo('config/opencode.example.jsonc'), 'utf8'));
  const provider = template.providers[providerID];
  provider.settings = { baseURL: relay.baseURL, apiKey: relay.key };
  provider.models = Object.fromEntries(aliases.map((alias) => [alias, {
    modelID: alias, capabilities: { tools: true, input: ['text', 'image', 'pdf'], output: ['text'] },
    limit: { context: 32_000, output: 2048 },
  }]));
  // OEP bounds the history of every model request in its relay (turn limits). OpenCode's own automatic compaction
  // sends a summary request that carries no OEP turn nonce, so the scoped relay refuses it (409) and the whole turn
  // fails, again on every retry. Long conversations therefore rely on the relay's history limit only.
  template.compaction = { auto: false };
  if (web) {
    template.skills = ['./' + skillDiscovery];
    const system = 'Answer the user using the supplied content. Explain when a document cannot be read. Use the authorized OEP tools for the task.';
    template.agents.inspector.system = system;
    template.agents.workbook.system = system;
  }
  if (mcp) template.mcp = { servers: { [mcp.name]: mcp.config } };
  return JSON.stringify(template);
}

export async function supervise(root: string, relay: { baseURL: string; key: string; redact?(text: string): string }, aliases: readonly string[], profile?: string,
  isolatedJob = false, mcp?: McpRegistration, startupSignal?: AbortSignal) {
  if (process.platform !== 'win32' || process.arch !== 'x64' || process.versions.node.split('.')[0] !== '24') {
    throw new Error('OEP runtime requires Windows x64 and Node.js 24');
  }
  const release = existsSync(atRepo('config/release.manifest.json'));
  const exe = atRepo(release ? 'vendor/opencode/opencode.exe' : '.phase0/assets/unpacked/opencode.exe');
  const openapi = atRepo(release ? 'vendor/opencode/openapi.json' : '.phase0/source/openapi.json');
  let expected: ReturnType<typeof pin>;
  try {
    expected = pin();
    const installed = JSON.parse(readFileSync(atRepo('node_modules/@opencode/client/package.json'), 'utf8'));
    const locked = JSON.parse(readFileSync(atRepo('package-lock.json'), 'utf8')).packages['node_modules/@opencode/client'];
    if (await sha256(exe) !== expected.windowsX64.binarySha256 ||
        await sha256(openapi) !== expected.openapi.sha256 ||
        installed.version !== expected.client.version || locked.integrity !== expected.client.integrity ||
        locked.version !== expected.client.version) throw new Error('OpenCode pin verification failed');
  } catch (error) { throw atStartupStage(error, 'pin-verify'); }
  const system = process.env.SystemRoot!;
  const baseEnv = { SystemRoot: system, WINDIR: system, SystemDrive: process.env.SystemDrive,
    COMSPEC: join(system, 'System32', 'cmd.exe'), PATH: [dirname(process.execPath), join(system, 'System32'), system].join(delimiter) };
  let checkedVersion: string | undefined;
  async function checkVersion() {
    let version: string;
    try {
      const { stdout } = await execVersion(exe, ['--version'], {
        encoding: 'utf8', env: baseEnv, windowsHide: true, timeout: 120_000, maxBuffer: 64 * 1024, signal: startupSignal,
      });
      version = stdout.trim().replace(/^opencode v?/, '');
    } catch (error) {
      startupSignal?.throwIfAborted();
      throw atStartupStage(error, (error as { killed?: boolean }).killed ? 'opencode-version-timeout' : 'opencode-version-failed');
    }
    if (`v${version}` !== expected.tag) throw new StartupFailure({ stage: 'opencode-version-failed' });
    return version;
  }

  const testScope = isolatedJob ? randomBytes(16).toString('hex') : undefined;
  async function launch() {
    startupSignal?.throwIfAborted();
    const version = checkedVersion ??= await checkVersion();
    const control = mkdtempSync(join(root, 'server-'));
    const folder = (name: string) => { const path = join(control, name); mkdirSync(path); return path; };
    const persistent = (name: string) => {
      if (!profile) return folder(name);
      const path = join(profile, name);
      mkdirSync(path, { recursive: true });
      return path;
    };
    const temp = folder('temp');
    const workspace = folder('workspace');
    const password = randomBytes(32).toString('hex');
    const port = await freePort();
    const redactLocal = redactFields([repo, root, profile ?? '', password, relay.key]);
    const redact = (text: string) => {
      const local = redactLocal(text);
      return relay.redact?.(local) ?? local;
    };
    const job = startJob(control, workspace, {
      ...baseEnv, HOME: profile ?? control, USERPROFILE: profile ?? control, APPDATA: persistent('roaming'), LOCALAPPDATA: persistent('local'), TEMP: temp, TMP: temp,
      XDG_CONFIG_HOME: persistent('config'), XDG_DATA_HOME: persistent('data'), XDG_CACHE_HOME: persistent('cache'), XDG_STATE_HOME: persistent('state'),
      OPENCODE_TEST_HOME: profile ?? control, OPENCODE_PASSWORD: password,
      OPENCODE_CONFIG_CONTENT: config(relay, aliases, Boolean(profile), mcp),
      OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_CONFIG_PROJECT_DISABLE: '1',
      OPENCODE_DISABLE_CLAUDE_CODE: '1', OPENCODE_FLAGS: '-automations',
      OEP_JOB_EXE: exe, OEP_JOB_PORT: String(port), ...(testScope && { OEP_JOB_TEST_SCOPE: testScope }),
    }, redact, startupSignal);
    try {
      const { pid, members } = await job.ready();
      const endpoint = openCodeEndpoint(port, pid, password, job.alive);
      const readiness = await job.waitForStartup(async (signal) => {
        try {
          const result = await endpoint.client.server.info({ signal });
          await endpoint.client.session.active({ signal });
          const unauthorized = await endpoint.request('/api/info', signal, false);
          await unauthorized.body?.cancel();
          return { version: result.version, unauthorized: unauthorized.status };
        } catch (error) { return retryReadiness(error); }
      });
      if (readiness.version !== version || readiness.unauthorized !== 401) throw new Error('Authenticated readiness mismatch');
      if (!job.alive()) throw await job.startupError();
      job.finishStartup();
      return { endpoint, control, version, pid, members, unauthorized: readiness.unauthorized, stop: job.stop, finished: job.finished };
    } catch (error) {
      const failure = error instanceof StartupFailure ? error : await job.startupError(error);
      const stopped = await job.stop().catch(cleanup => {
        throw new AggregateError([failure, cleanup], 'Job startup and cleanup failed', { cause: failure });
      });
      if (stopped.supervisorExit === 23) throw new Error('Existing OEP launcher');
      startupSignal?.throwIfAborted();
      throw failure;
    }
  }

  try { return await launch(); }
  catch (error) {
    startupSignal?.throwIfAborted();
    if (error instanceof Error && error.message === 'Existing OEP launcher') throw error;
    await pause(500);
    return launch();
  }
}
