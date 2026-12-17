import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeSync } from 'node:fs';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { startAdapter, workbenchListener } from '../../adapter/src/main.ts';
import { ExternalExecutor } from '../../adapter/src/runs/external-executor.ts';
import { directExternalHelpers } from '../../adapter/src/runs/external-direct.ts';
import { windowsGeminiCredentials } from '../../adapter/src/runs/external-gemini-auth.ts';
import { externalHelperInstaller } from '../../adapter/src/runs/external-install.ts';
import { WebStore } from '../../adapter/src/runs/web-store.ts';
import { adoptUntrustedLocalMcp } from '../../adapter/src/runs/mcp-trust.ts';
import { canonicalWorkspaceDirectory, checkDirectory } from '../../adapter/src/runs/workspace.ts';
import { closeWorkspaceWorkers } from '../../adapter/src/runs/workspace-task.ts';
import { fileWorkerPool } from '../../adapter/src/runs/project-file-worker.ts';
import { acquireBrowserLauncher, openBrowser, requestedReopen } from './browser.ts';
import { desktopChannel, type DesktopChannel } from './desktop-channel.ts';
import { repo } from './paths.ts';
import { startRuntime } from './runtime.ts';
import { gatewayCredentialEnvironment, gatewayCredentialNames } from '../../adapter/src/opencode/gateway.ts';
import { BuiltinGateway } from '../../adapter/src/llm-gateway/control.ts';
import { gatewayHomes } from '../../adapter/src/llm-gateway/detect.ts';
import { startupGatewayConnection } from './gateway-connection.ts';
import type { CredentialEnvironment } from '../../adapter/src/runs/custom-mcp-credentials.ts';
import { pickLocalReference, type ReferencePicker } from '../../adapter/src/runs/reference-picker.ts';
import type { SecretStore } from '../../adapter/src/runs/secret-entry.ts';
import type { StartupStage } from '../../../packages/contracts/src/startup.ts';
import { gatewayBuiltinSetupFile, gatewayRemoteSetupFile } from '../../../packages/contracts/src/gateway-handoff.ts';
import { StartupFailure, atStartupStage, logStartupFailure, writeStartupFailure } from './startup-failure.ts';

function installedRoot() {
  if (!/^\d+\.\d+\.\d+$/.test(basename(repo)) || !existsSync(join(repo, 'config/release.manifest.json'))) return;
  return dirname(repo);
}

function checkMaintenance(install: string) {
  const journal = join(install, 'upgrade.journal.json');
  if (existsSync(join(install, 'upgrade.active')) || (existsSync(journal) &&
      !['committed', 'rolledBack'].includes(JSON.parse(readFileSync(journal, 'utf8')).state))) {
    throw new Error('OEP 升級或回退尚未完成。請先執行回退。');
  }
}

export async function launch(test?: { dataRoot: string; credentials: CredentialEnvironment; handoff: (url: string) => Promise<void>;
  fetchGateway?: typeof fetch; builtinGateway?: BuiltinGateway }, desktop?: DesktopChannel) {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Windows x64 is required');
  const data = test?.dataRoot ?? (process.env.OEP_DATA_DIR || join(process.env.LOCALAPPDATA!, 'OEP'));
  if (!isAbsolute(data)) throw new Error('The data directory must be absolute');
  const install = installedRoot();
  if (install) checkMaintenance(install);
  const bundledPython = join(repo, 'vendor/python/python.exe');
  if (existsSync(bundledPython)) {
    process.env.OEP_PYTHON = bundledPython;
    process.env.PYTHONDONTWRITEBYTECODE = '1';
  }
  const desktopTest = Boolean(desktop && process.env.NODE_TEST_CONTEXT && process.env.OEP_DESKTOP_E2E === '1');
  const synthetic = Boolean(test || process.env.NODE_TEST_CONTEXT);
  const builtinGateway = test?.builtinGateway ?? (!synthetic && install ? new BuiltinGateway() : null);
  const startupTiming = desktop ? (phase: string, started: number) => console.log(JSON.stringify({
    event: 'desktop-startup', phase, elapsedMs: Math.round(performance.now() - started), processMs: Math.round(process.uptime() * 1000),
  })) : undefined;
  const homes = synthetic ? { oep: test?.builtinGateway?.home } : gatewayHomes();
  let credentials = test?.credentials ?? gatewayCredentialEnvironment;
  const picker: ReferencePicker | undefined = desktop && ((kind, locale, signal, purpose) =>
    kind === 'folder' ? desktop.pickFolder(locale, signal, purpose) : pickLocalReference(kind, locale, signal, purpose));
  // The packaged desktop gate starts the real service in a separate process. Keep its fixture credentials in memory.
  let projectSecretStore: SecretStore | undefined;
  if (desktopTest) {
    const gateway = new Map(gatewayCredentialNames.map(name => [name as string, process.env[name]]));
    credentials = {
      readCredentials: names => Object.fromEntries(names.map(name => [name, gateway.get(name)])),
      writeCredential: (name, value) => { if (value === null) gateway.delete(name); else gateway.set(name, value); },
    };
    const secrets = new Map<string, string>();
    projectSecretStore = {
      read: target => secrets.get(target),
      write: (target, value) => { secrets.set(target, value); },
      remove: target => { secrets.delete(target); },
      list: prefix => [...secrets.keys()].filter(target => target.startsWith(prefix)),
    };
  }
  // The desktop shell loads the pairing URL in its own window instead of the default browser.
  const handoff = test?.handoff ?? desktop?.ready ?? openBrowser;
  const web = join(data, 'web');
  mkdirSync(web, { recursive: true });
  const root = canonicalWorkspaceDirectory(web);
  const release = await acquireBrowserLauncher(root);
  if (!release) {
    // Another OEP launcher owns this data root. It has been asked to reopen its window.
    await desktop?.busy();
    return;
  }
  const stop = Promise.withResolvers<void>();
  const stopStartup = new AbortController();
  const requestStop = () => { stopping = true; stopStartup.abort(); stop.resolve(); };
  let stopping = false;
  const stoppedForMaintenance = () => install && existsSync(join(install, 'stop-' + process.pid + '.request'));
  process.once('SIGINT', requestStop);
  process.once('SIGTERM', requestStop);
  let current: { pairURL(): string } | undefined;
  let listener: ReturnType<typeof workbenchListener> | undefined;
  desktop?.attach(requestStop, () => current?.pairURL());
  let stage: StartupStage | undefined = 'profile';
  try {
    const profile = join(root, 'profile');
    mkdirSync(profile, { recursive: true });
    checkDirectory(profile);
    let startBuiltin = Boolean(builtinGateway);
    let preferUserCredentials = Boolean(test) || desktopTest;
    while (!stopping) {
      stage = 'profile';
      const restart = Promise.withResolvers<boolean>();
      let started = performance.now();
      const store = new WebStore(join(root, 'web.sqlite'));
      startupTiming?.('workbench-database', started);
      const { customMcp, gateway } = await (async () => {
        try {
          const gatewayStarted = performance.now();
          preferUserCredentials ||= store.gatewayConnectionChanged() || Boolean(store.gatewaySetupLocale());
          const selected = !existsSync(join(data, gatewayRemoteSetupFile)) &&
            (store.gatewayUsesBuiltin() || existsSync(join(data, gatewayBuiltinSetupFile)));
          const gateway = await startupGatewayConnection(data, store, credentials, preferUserCredentials, homes, test?.fetchGateway, builtinGateway,
            Boolean(builtinGateway?.installed()))
            .catch(() => ({ url: undefined, key: undefined })); // Keep setup available if credential access fails.
          startupTiming?.('gateway-selection', gatewayStarted);
          if (startBuiltin) {
            startBuiltin = false;
            const status = builtinGateway?.snapshot();
            if (status?.state !== 'serving' || status.issue || status.configStale) {
              const gatewayLaunch = performance.now();
              void builtinGateway?.startOnLaunch(selected).catch(() => undefined)
                .finally(() => startupTiming?.('gateway-launch', gatewayLaunch));
            }
          }
          adoptUntrustedLocalMcp(store.customMcpServers(), definition => store.saveCustomMcp(definition));
          return { customMcp: store.customMcpServers(), gateway };
        }
        finally { store.close(); }
      })();
      const settings = gateway.url ? { url: gateway.url, key: gateway.key ?? '' } : undefined;
      if (!settings) preferUserCredentials = true;
      const checkStartupStop = install && setInterval(() => { if (stoppedForMaintenance()) requestStop(); }, 1_000);
      started = performance.now();
      const runtime = await startRuntime(mkdtempSync(join(root, 'launch-')), undefined, profile, customMcp,
        { gateway: settings && { ...settings, fetch: test?.fetchGateway }, gatewayCatalog: 'catalog' in gateway ? gateway.catalog : undefined,
          isolatedJob: Boolean(test) || Boolean(process.env.NODE_TEST_CONTEXT),
          startupSignal: stopStartup.signal, startupTiming }).finally(() => { if (checkStartupStop) clearInterval(checkStartupStop); });
      startupTiming?.('runtime', started);
      let adapter: Awaited<ReturnType<typeof startAdapter>> | undefined;
      let reopen: NodeJS.Timeout | undefined;
      let attention: NodeJS.Timeout | undefined;
      let keepPairing = false;
      try {
        if (stopping) break;
        // Helpers run directly as the owner. Tests never look for CLIs installed on the test computer: only the
        // packaged desktop test runs helpers, and only the fake CLIs it names by their configured paths.
        const external = test || synthetic && !desktopTest ? undefined : {
          executor: new ExternalExecutor(root, directExternalHelpers({ root, search: !synthetic && !desktopTest,
            geminiCredentials: !synthetic && !desktopTest && process.platform === 'win32' ? windowsGeminiCredentials() : undefined }),
            { redact: text => runtime.redact(text) }), checkOnStart: true,
          ...(!synthetic && !desktopTest && process.platform === 'win32' && { installHelper: externalHelperInstaller() }),
        };
        started = performance.now();
        const service = adapter = await startAdapter(root, runtime, requestStop, !test && !process.env.NODE_TEST_CONTEXT, restart.resolve,
          undefined, external, undefined, picker, { dataRoot: dirname(root), gatewayCredentials: credentials,
            gatewayCurrent: gateway, fetchGateway: test?.fetchGateway, projectSecretStore, builtinGateway,
            ...(synthetic && { gatewayDetect: { handoffPath: homes.oep ? join(homes.oep, 'handoff.json') : '', homes } }), listener, startupTiming });
        startupTiming?.('adapter-listening', started);
        stage = 'other';
        if (requestedReopen(root, service.pairURL)) service.checkGatewayNow();
        current = service;
        if (!listener) await handoff(service.pairURL());
        else if (desktop) await desktop.ready(service.workbenchURL());
        stage = undefined;
        if (desktop) {
          // The desktop shell shows the count on the taskbar and tray even while its window is hidden.
          const post = () => {
            try { void desktop.attention(service.desktopAttention()); }
            catch { console.error('OEP could not read the new items for the desktop shell'); }
          };
          post();
          attention = setInterval(post, 20_000);
        }
        reopen = setInterval(() => {
          try {
            if (stoppedForMaintenance()) requestStop();
            else if (requestedReopen(root, service.pairURL)) {
              service.checkGatewayNow();
              if (desktop) void desktop.reopen();
              else void handoff(service.pairURL()).catch(() => console.error('OEP could not reopen the browser'));
            }
          } catch { console.error('OEP could not read its browser reopen request'); }
        }, 1_000);
        keepPairing = Boolean(await Promise.race([stop.promise, restart.promise,
          runtime.finished.then(() => { throw new Error('OpenCode stopped'); })])) && !stopping;
      } finally {
        if (reopen) clearInterval(reopen);
        if (attention) clearInterval(attention);
        current = undefined;
        try {
          await adapter?.close(keepPairing);
          if (adapter) listener = keepPairing ? adapter.listener : undefined;
        }
        finally {
          const result = await runtime.stop();
          if (result.supervisorExit !== 0 || result.childExit !== 0 || result.orphans !== 0) {
            stopping = true;
            process.exitCode = 1;
          }
        }
      }
    }
  } catch (error) {
    if (error === stopStartup.signal.reason && stopping) return;
    if (!stage) throw error;
    const failure = atStartupStage(error, stage);
    writeStartupFailure(root, { stage: failure.report.stage, executionPolicyBlocked: failure.report.executionPolicyBlocked, reason: failure.report.reason });
    throw failure;
  } finally {
    if (listener?.server.listening) await new Promise<void>(resolve => listener!.server.close(() => resolve()));
    process.removeListener('SIGINT', requestStop);
    process.removeListener('SIGTERM', requestStop);
    // Project folder browsing keeps Python file workers in the workspace threads. They end with the service.
    try { await closeWorkspaceWorkers(); }
    finally {
      fileWorkerPool.close();
      await release();
    }
  }
}

// Once the service has stopped, the launcher must exit so maintenance can replace its files. Anything still open at
// that point (a child process, a socket, a timer) is a leak: name its kind in the service log and exit anyway.
export function exitWhenStopped(delay = 2_000) {
  setTimeout(() => {
    const open = process.getActiveResourcesInfo().filter(kind => kind !== 'Timeout' && kind !== 'TTYWrap');
    // Written synchronously: process.exit() does not wait for a piped stderr to drain.
    writeSync(2, `OEP service still had open resources after stopping: ${open.join(', ') || 'none'}\n`);
    process.exit();
  }, delay).unref();
}

export function startupFailure(error: unknown) {
  if (error instanceof StartupFailure) error = error.cause;
  if (error instanceof Error && /^(?:執行紀錄|知識|Telegram)資料庫版本比程式新。$/.test(error.message.split('請')[0])) {
    return '資料庫版本比程式新。請使用新版程式或先回退資料。';
  }
  if (error instanceof Error && (error.message === 'OEP 升級或回退尚未完成。請先執行回退。' ||
    error.message === 'Telegram 資料庫版本無效。')) return error.message;
  return 'OEP could not start or stop. Check the local OEP data directory and the setup instructions.';
}

if (import.meta.main) {
  const desktop = process.argv.includes('--desktop') ? desktopChannel() : undefined;
  try { await launch(undefined, desktop); }
  catch (error) {
    const failure = atStartupStage(error, 'other');
    const message = startupFailure(failure);
    logStartupFailure(failure);
    console.error(message);
    const { stage, executionPolicyBlocked, reason } = failure.report;
    await desktop?.failed(message, { stage, executionPolicyBlocked, reason });
    process.exitCode = 1;
  } finally {
    desktop?.close();
    exitWhenStopped();
  }
}
