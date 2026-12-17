import { appendFileSync, mkdtempSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { discoverGatewayModels, gatewayAliases, gatewayPing, gatewaySearch, gatewaySettings, maxSelectedModels, startGateway,
  type GatewayModelCatalog } from '../../adapter/src/opencode/gateway.ts';
import { gatewayVoice } from '../../adapter/src/opencode/gateway-voice.ts';
import type { GatewayConnection, GatewayTrace } from '../../adapter/src/opencode/gateway.ts';
import { assistantMessages, createSession, promptID, submitOnce } from '../../adapter/src/opencode/sessions.ts';
import { waitForOutcome } from '../../adapter/src/opencode/reconcile.ts';
import { supervise } from './supervisor.ts';
import { startKnowledgeRuntime } from './knowledge.ts';
import { startAppModels } from '../../adapter/src/opencode/app-models.ts';
import { WebStore } from '../../adapter/src/runs/web-store.ts';
import { defaultTurnConcurrency, ModelSeat } from '../../adapter/src/opencode/model-seat.ts';
import { startBrokerMcp } from '../../adapter/src/opencode/broker-mcp.ts';
import type { ApplicationToolDefinition } from '../../adapter/src/opencode/broker-mcp.ts';
import { discoverRemoteMcp } from '../../adapter/src/opencode/remote-mcp-broker.ts';
import type { InitialMcpConnection, RemoteMcpBroker, RemoteMcpTransport } from '../../adapter/src/opencode/remote-mcp-broker.ts';
import { ToolTickets } from '../../adapter/src/opencode/tool-tickets.ts';
import { brokerMcpName } from '../../adapter/src/opencode/permissions.ts';
import { McpOAuth } from '../../adapter/src/opencode/mcp-oauth.ts';
import { windowsCredentials, type CredentialEnvironment } from '../../adapter/src/runs/custom-mcp-credentials.ts';
import { exaCredentialName, exaSearch } from '../../adapter/src/opencode/exa-search.ts';
import { openBrowser } from './browser.ts';
import { monitorMcpTrust, readMcpFingerprint, type ReadMcpFingerprint } from '../../adapter/src/runs/mcp-trust.ts';
import { startCustomMcpBridge } from './custom-mcp-bridge.ts';

import type { CustomMcp } from '../../adapter/src/runs/custom-mcp.ts';
import { webReader } from '../../adapter/src/opencode/web-read.ts';
import { browserSearch } from './browser-search.ts';
import { renderedReader } from './rendered-read.ts';
import { WebEdge } from './web-edge.ts';
import { windowsSystemNetwork } from '../../adapter/src/opencode/system-proxy.ts';
import { AgentBrowser } from './agent-browser.ts';
import { EdgeTeamsDriver } from '../../adapter/src/runs/teams-edge.ts';
import { bundledSearxng, LocalSearxng } from './searxng.ts';
import { repo } from './paths.ts';
import { StartupReadiness } from '../../adapter/src/runs/startup-readiness.ts';
import type { StartupStage } from '../../../packages/contracts/src/startup.ts';
import { atStartupStage, writeStartupFailure } from './startup-failure.ts';
import { GatewayHealth } from './gateway-health.ts';

export type Runtime = Awaited<ReturnType<typeof startRuntime>>;

type SyntheticGateway = Omit<Parameters<typeof startGateway>[0], 'trace' | 'web' | 'managed' | 'scoped' | 'additionalAlias'> & {
  isolatedJob?: boolean; remoteMcpTransport?: RemoteMcpTransport;
  mcpCredentials?: CredentialEnvironment; openMcpBrowser?: (url: string) => Promise<void>; mcpFingerprint?: ReadMcpFingerprint;
  readWebPage?: ReturnType<typeof webReader>;
  browserSearch?: ReturnType<typeof browserSearch>;
  exaSearch?: ReturnType<typeof exaSearch>;
  webEdge?: WebEdge;
  searxng?: LocalSearxng;
};

type WebRuntime = { gateway?: GatewayConnection; gatewayCatalog?: GatewayModelCatalog; isolatedJob?: boolean; startupSignal?: AbortSignal;
  startupTiming?: (phase: string, started: number) => void };

export async function startRuntime(root: string, synthetic?: SyntheticGateway, profile?: string, customMcp: readonly CustomMcp[] = [],
  web?: WebRuntime) {
  const startup: { stage: StartupStage } = { stage: profile ? 'profile' : 'other' };
  try { return await createRuntime(startup, root, synthetic, profile, customMcp, web); }
  catch (error) {
    web?.startupSignal?.throwIfAborted();
    const failure = atStartupStage(error, startup.stage);
    writeStartupFailure(root, failure.report);
    throw failure;
  }
}

async function createRuntime(startup: { stage: StartupStage }, root: string, synthetic: SyntheticGateway | undefined,
  profile: string | undefined, customMcp: readonly CustomMcp[], web?: WebRuntime) {
  const settings: GatewayConnection = { ...(synthetic ?? (web ? web.gateway ?? {
    url: 'http://127.0.0.1:1', key: randomBytes(32).toString('hex'),
    fetch: async () => new Response(null, { status: 503 }),
  } : gatewaySettings())) };
  let credentialsConfigured = !web || Boolean(web.gateway);
  const builtInAliases = synthetic ? synthetic.aliases ?? [synthetic.alias] : gatewayAliases;
  let alias = synthetic?.alias ?? process.env.OEP_MODEL_ALIAS ?? gatewayAliases[0];
  let aliases: string[] = [...builtInAliases];
  let modelCatalog: GatewayModelCatalog | undefined;
  let gatewayReachable: boolean | undefined;
  let gatewayFailures = 0;
  function observeGateway(reachable: boolean) {
    if (reachable) {
      gatewayFailures = 0;
      gatewayReachable = true;
    } else if (++gatewayFailures >= 2) {
      gatewayReachable = false;
    }
  }
  const health = new GatewayHealth();
  // True after the gateway said it does not serve a model this run uses: the model list is read again.
  let catalogStale = false;
  const invalidModel = (name: string) => { if (health.rejected(name)) catalogStale = true; };
  const quickAliases = () => !catalogStale && modelCatalog ? modelCatalog.ids : [];
  async function refreshModels(store: WebStore, initialCatalog?: GatewayModelCatalog) {
    if (!credentialsConfigured) return false;
    const catalog = initialCatalog ?? await discoverGatewayModels(settings);
    observeGateway(Boolean(catalog));
    if (!catalog) return false;
    modelCatalog = catalog;
    catalogStale = false;
    store.saveModelCatalog(catalog, builtInAliases, alias);
    // This run follows the gateway's list at once: health checks, the default and model calls never use a built-in alias
    // the gateway does not serve (colleague report: claude-haiku-4-5 → 400 "Invalid model name"). Models the gateway adds
    // reach OpenCode's model list after a restart, which Settings offers.
    const served = aliases.filter(name => catalog.ids.includes(name));
    if (served.length && served.length !== aliases.length) {
      aliases.splice(0, aliases.length, ...served);
      if (!served.includes(alias)) {
        const { defaultAlias } = store.modelSelection(builtInAliases, alias);
        alias = served.includes(defaultAlias) ? defaultAlias : served[0];
      }
    }
    return true;
  }
  if (profile) {
    const store = new WebStore(join(dirname(profile), 'web.sqlite'));
    try {
      await refreshModels(store, web?.gatewayCatalog);
      if (store.defaultAlias() === undefined && !builtInAliases.includes(alias)) throw new Error('Model alias is not approved');
      const selection = store.modelSelection(builtInAliases, alias);
      aliases = selection.ids;
      alias = selection.defaultAlias;
    } finally { store.close(); }
  }
  if (!aliases.includes(alias)) throw new Error('Model alias is not approved');
  if (!profile) aliases = [alias];
  startup.stage = 'other';
  const audit = (name: string, record: object) => appendFileSync(join(root, name), `${JSON.stringify(record)}\n`);
  const requests: GatewayTrace[] = [];
  const gatewayReplies = new Set<() => void>();
  const relay = await startGateway({
    ...settings, upstream: settings, alias, aliases, web: Boolean(profile), managed: true, scoped: Boolean(profile), trace: (value) => {
      requests.push(value);
      audit('gateway.jsonl', value);
      if (value.status === 200) observeGateway(true);
      else if (value.error === 'transport' || value.error === 'local-gateway-restarting' || value.error === 'timeout' && value.upstreamStatus === null) {
        observeGateway(false);
        if (gatewayReachable === false) catalogStale = true;
      }
      if (value.status === 200 && value.output === 'text') for (const notify of gatewayReplies) notify();
    },
    // A model the gateway does not serve means the list is out of date: read /v1/models again instead of retrying it.
    invalidModel,
  });
  const gatewaySince = (cursor: number, turn?: string) => requests.filter(request =>
    request.request > cursor && (turn === undefined || request.turn === turn));
  // Turns of different conversations share these seats; OEP sets the owner's number once its settings are read.
  const modelSeat = new ModelSeat(defaultTurnConcurrency);
  let supervisor: Awaited<ReturnType<typeof supervise>>;
  const startupReadiness = new StartupReadiness();
  let knowledge: Awaited<ReturnType<typeof startKnowledgeRuntime>> | undefined;
  let appModels: Awaited<ReturnType<typeof startAppModels>> | undefined;
  const toolTickets = profile ? new ToolTickets() : undefined;
  const mcpOAuth = profile ? new McpOAuth(dirname(profile), synthetic?.openMcpBrowser ?? openBrowser, synthetic?.mcpCredentials) : undefined;
  let broker: Awaited<ReturnType<typeof startBrokerMcp>> | undefined;
  let applicationTools: readonly ApplicationToolDefinition[] = [];
  let remoteMcp: RemoteMcpBroker | undefined;
  let customDefinitions = customMcp;
  const discoverCustomMcp = (definitions: readonly CustomMcp[], initial?: InitialMcpConnection) => discoverRemoteMcp(definitions, relay.redact,
    synthetic?.isolatedJob && synthetic.fetch ? synthetic.remoteMcpTransport : undefined, mcpOAuth,
    { trusted: monitorMcpTrust(mcpFingerprint), open: (definition, signal) =>
      startCustomMcpBridge(definition, synthetic?.mcpCredentials?.readCredentials, signal) },
    synthetic?.mcpCredentials?.readCredentials, initial);
  // Applies the owner's custom MCP changes without restarting OpenCode: OpenCode reaches custom tools only through
  // OEP's broker, so the broker starts the new servers, serves their tools and stops the old processes.
  let reloading = Promise.resolve();
  const mcpLifetime = new AbortController();
  const reloadCustomMcp = (definitions: readonly CustomMcp[], initial?: InitialMcpConnection) => reloading = reloading.catch(() => {}).then(async () => {
    if (!broker || !remoteMcp) throw new Error('Custom MCP is unavailable');
    const signal = initial ? AbortSignal.any([initial.signal, mcpLifetime.signal]) : mcpLifetime.signal;
    signal.throwIfAborted();
    const next = await discoverCustomMcp(definitions, initial && { id: initial.id, signal });
    if (signal.aborted) {
      await next.close();
      signal.throwIfAborted();
    }
    const previous = remoteMcp;
    broker.replace(next);
    remoteMcp = next;
    customDefinitions = definitions;
    await previous.close().catch(() => { console.error('OEP could not stop a replaced local MCP server'); });
  });
  const mcpFingerprint = synthetic?.isolatedJob && synthetic.fetch && synthetic.mcpFingerprint || readMcpFingerprint;
  // Web access follows the Windows system proxy (Internet Options, PAC/WPAD or the Edge proxy policy).
  const systemNetwork = profile && process.platform === 'win32' && !synthetic && !process.env.NODE_TEST_CONTEXT ?
    windowsSystemNetwork() : undefined;
  // OEP's dedicated persistent Edge for web reading and agent browsing. It starts on first use and stops with the runtime.
  const webEdge = profile ? synthetic?.isolatedJob ? synthetic.webEdge :
    new WebEdge({ profile: join(dirname(dirname(profile)), 'web-edge', 'profile'), network: systemNetwork }) : undefined;
  const agentBrowser = webEdge && new AgentBrowser(webEdge, join(dirname(dirname(profile!)), 'web-edge', 'evidence'));
  // Teams on the web in its own Edge profile, signed in once by the owner (DECISIONS 2026-12-11). Isolated test runtimes
  // get none; tests pass a driver for the fake Teams page to the adapter instead.
  const teamsDriver = profile && !synthetic?.isolatedJob ?
    new EdgeTeamsDriver({ profile: join(dirname(dirname(profile)), 'teams-edge', 'profile'), network: systemNetwork }) : undefined;
  // The bundled SearXNG fallback search source starts on first use and stops with the runtime.
  const searxngOptions = profile && !synthetic?.isolatedJob ? bundledSearxng(repo, dirname(dirname(profile))) : undefined;
  const searxng = synthetic?.isolatedJob ? synthetic.searxng : searxngOptions &&
    new LocalSearxng({ ...searxngOptions, contact: process.env.OEP_SEARXNG_CONTACT || undefined });
  async function closeRelays() {
    mcpLifetime.abort();
    await reloading.catch(() => {});
    toolTickets?.close();
    mcpOAuth?.close();
    const results = await Promise.allSettled([broker?.close(), remoteMcp?.close(), knowledge?.close(), appModels?.close(), relay.close(),
      synthetic?.isolatedJob ? undefined : webEdge?.close(), synthetic?.isolatedJob ? undefined : searxng?.stop(), teamsDriver?.close()]);
    systemNetwork?.close();
    if (results.some((result) => result.status === 'rejected')) throw new Error('Runtime relays could not close');
  }
  try {
    if (profile) {
      startup.stage = 'knowledge';
      knowledge = await startKnowledgeRuntime(profile, root, { ...settings, upstream: settings, alias, aliases,
        additionalAlias: name => quickAliases().includes(name), invalidModel }, () => alias, modelSeat);
      // Applications' models.generate: its own unscoped relay, independent of the legacy knowledge runtime.
      appModels = await startAppModels(root, { ...settings, upstream: settings, alias, aliases,
        additionalAlias: name => quickAliases().includes(name), invalidModel }, () => alias, modelSeat);
    }
    if (toolTickets) {
      startup.stage = 'broker';
      remoteMcp = await discoverCustomMcp(customMcp);
      broker = await startBrokerMcp(toolTickets, remoteMcp);
      broker.setApplicationTools(applicationTools);
      startupReadiness.broker();
    }
    startup.stage = 'other';
    supervisor = await supervise(root, relay, aliases, profile, synthetic?.isolatedJob ?? web?.isolatedJob,
      broker && { name: brokerMcpName, config: broker.config }, web?.startupSignal, web?.startupTiming);
    startupReadiness.runtime();
  } catch (error) {
    try { await closeRelays(); }
    catch (cleanup) { throw new AggregateError([error, cleanup], 'Supervisor and relay cleanup failed', { cause: error }); }
    throw error;
  }
  let stopped: ReturnType<typeof supervisor.stop> | undefined;
  const stop = () => stopped ??= (async () => {
    mcpLifetime.abort();
    toolTickets?.close();
    try {
      const result = await supervisor.stop();
      audit('lifecycle.jsonl', { event: 'stop', ...result });
      return result;
    } finally { await closeRelays(); }
  })();
  const { client } = supervisor.endpoint;
  try {
    const initial = { event: 'ready', version: supervisor.version, unauthenticated: supervisor.unauthorized,
      ipv4: (await supervisor.endpoint.listeners()).length, jobMembers: supervisor.members };
    audit('lifecycle.jsonl', initial);
    async function checkHealth(retries: number) {
      const started = Date.now();
      const cursor = relay.requestCursor();
      const workspace = mkdtempSync(join(root, 'health-'));
      const nonce = `READY-${randomBytes(4).toString('hex').toUpperCase()}`;
      const submissionID = promptID();
      let sessionID: string | undefined;
      let reason = 'turn-failed';
      try {
        sessionID = await createSession(client, workspace, 'inspector', alias);
        const admitted = await submitOnce(client, { sessionID, id: submissionID, text: `Reply with exactly ${nonce} and no other content.` });
        if (admitted === 'indeterminate') return reason;
        const outcome = await waitForOutcome(client, sessionID, undefined, 45_000);
        const calls = gatewaySince(cursor);
        if (!calls.length || calls.some((request) => request.status !== 200)) reason = 'gateway-failed';
        else if (calls.every((request) => request.output === 'empty')) reason = 'empty-output';
        else if (outcome === 'succeeded') {
          const reply = (await assistantMessages(client, sessionID)).at(-1)?.content
            .flatMap((part) => part.type === 'text' ? [part.text] : []).join('').trim();
          reason = reply === nonce ? 'passed' : reply ? 'reply-mismatch' : 'empty-output';
        }
        return reason;
      } finally {
        audit('health.jsonl', { alias, sessionID, submissionID, retries, passed: reason === 'passed', reason,
          elapsedMs: Date.now() - started, modelCalls: gatewaySince(cursor) });
      }
    }
    if (!profile) {
      const cursor = relay.requestCursor();
      const firstHealth = await checkHealth(0);
      // One fresh health turn is allowed after an empty reply or a transient upstream 5xx (gateway cold start).
      const transient = firstHealth === 'gateway-failed' &&
        gatewaySince(cursor).some((request) => typeof request.upstreamStatus === 'number' && request.upstreamStatus >= 500);
      const health = firstHealth === 'empty-output' || transient ? await checkHealth(1) : firstHealth;
      if (health !== 'passed') throw new Error('Model health turn failed');
    }
    let gatewayCheckedAt: number | undefined;
    let gatewayDuration: number | undefined;
    const aliasHealth = () => aliases.map((name) => ({ alias: name, healthy: health.healthy(name) }));
    const testModel = gatewayPing(settings, invalidModel);
    let testing = false;
    async function checkModel(name: string) {
      if (checking || testing) return;
      testing = true;
      try {
        const startedAt = Date.now();
        const healthy = await health.probe(name, testModel);
        // A failed check of one alias only says that the selected model did not answer.
        if (healthy) observeGateway(true);
        gatewayCheckedAt = Date.now();
        gatewayDuration = gatewayCheckedAt - startedAt;
        return { healthy };
      } finally { testing = false; }
    }
    let nextCheck = 0;
    let checking = false;
    async function checkAliases(retryOnly = false) {
      if (checking || testing || !retryOnly && Date.now() < nextCheck) return false;
      // Only owner-requested checks can repeat a healthy probe before its retry window.
      const due = retryOnly ? health.due(aliases) : aliases;
      if (!retryOnly) nextCheck = Date.now() + 30_000;
      if (!due.length) return !retryOnly;
      checking = true;
      try {
        const startedAt = Date.now();
        await Promise.all(due.map(name => health.probe(name, relay.ping)));
        observeGateway(aliases.some(name => health.healthy(name)));
        gatewayCheckedAt = Date.now();
        gatewayDuration = gatewayCheckedAt - startedAt;
        audit('health.jsonl', { checkedAt: Date.now(), aliases: aliasHealth() });
        return true;
      } finally { checking = false; }
    }
    if (credentialsConfigured && profile && (!synthetic || synthetic.aliases)) {
      const initialCheck = checkAliases().finally(() => { nextCheck = 0; });
      if (web) void initialCheck.catch(() => {});
      else await initialCheck;
    }
    let configuredModels = [...aliases];
    async function connectBuiltin(store: WebStore, connection: GatewayConnection, catalog: GatewayModelCatalog,
      save: (defaultAlias: string) => void, preferred?: string, requestedAlias?: string) {
      const previous = store.modelSelection(builtInAliases, alias);
      const selected = previous.ids.filter(name => catalog.ids.includes(name));
      const nextAlias = requestedAlias && catalog.ids.includes(requestedAlias) ? requestedAlias : selected.includes(previous.defaultAlias) ? previous.defaultAlias :
        selected[0] ?? (preferred && catalog.ids.includes(preferred) ? preferred : catalog.ids[0]);
      if (!selected.includes(nextAlias)) {
        if (selected.length === maxSelectedModels) selected.pop();
        selected.push(nextAlias);
      }
      const reload = selected.some(name => !configuredModels.includes(name));
      if (reload) await supervisor.reloadModels(selected);
      try { save(nextAlias); }
      catch (error) {
        if (reload) await supervisor.reloadModels(configuredModels);
        throw error;
      }
      if (reload) configuredModels = [...selected];
      const changedConnection = !credentialsConfigured || settings.url !== connection.url || settings.key !== connection.key;
      relay.protectUpstream(connection);
      knowledge?.protectUpstream(connection);
      appModels?.protectUpstream(connection);
      Object.assign(settings, connection);
      aliases.splice(0, aliases.length, ...selected);
      alias = nextAlias;
      knowledge?.updateModels();
      credentialsConfigured = true;
      observeGateway(true);
      modelCatalog = catalog;
      catalogStale = false;
      if (changedConnection) health.reset();
      if (changedConnection || reload) await checkAliases(true);
    }
    const logWebSearch = (attempt: { engine: string; outcome: string; durationMs: number; status?: number; results: number }) =>
      console.log(JSON.stringify({ event: 'web-search-attempt', ...attempt, status: attempt.status ?? null }));
    let localSearch: ReturnType<typeof browserSearch> | undefined;
    if (profile) {
      if (synthetic?.isolatedJob) localSearch = synthetic.browserSearch;
      else if (!synthetic && !web?.isolatedJob && !process.env.NODE_TEST_CONTEXT) {
        // One service-log line per engine attempt (engine, outcome, HTTP status, Edge error, duration), never the query.
        localSearch = browserSearch(relay.redact, undefined, { network: systemNetwork, onAttempt: logWebSearch });
      }
    }
    const readPage = webReader(undefined, undefined, webEdge && renderedReader({ edge: webEdge }), undefined, systemNetwork);
    const hostedSearch = synthetic?.exaSearch ?? (profile && !synthetic && !web?.isolatedJob && !process.env.NODE_TEST_CONTEXT ?
      exaSearch(join(dirname(profile), 'exa-search-cooldown.json'),
        windowsCredentials({ [exaCredentialName]: 'OEP/Search/Exa' }, false), relay.redact,
        { onAttempt: logWebSearch, onKey: relay.addMarker }) : undefined);
    return { ...initial, root, get credentialsConfigured() { return credentialsConfigured; }, get alias() { return alias; },
      get gatewayReachable() { return gatewayReachable; },
      aliases, builtInAliases, aliasHealth, checkAliases, checkModel, refreshModels, connectBuiltin,
      /** Whether this run uses the gateway's own model list (read and not reported out of date), not the built-in stand-in. */
      get modelsCurrent() { return Boolean(modelCatalog) && !catalogStale; },
      setDefaultAlias(name: string) {
        if (!aliases.includes(name)) throw new Error('Model alias is not approved');
        alias = name;
      },
      endpoint: supervisor.endpoint, client, stop, finished: supervisor.finished, redact: relay.redact,
      addRedactionMarker: relay.addMarker, knowledge, appModels,
      /** Serves the enabled Applications' read-only agent tools through the broker (kept for a broker that starts later). */
      setApplicationTools(tools: readonly ApplicationToolDefinition[]) { applicationTools = tools; broker?.setApplicationTools(tools); },
      get customMcp() { return customDefinitions; }, get remoteMcp() { return remoteMcp; }, reloadCustomMcp, mcpOAuth, mcpFingerprint,
      startupReadiness, gatewayObservation: () => ({ at: gatewayCheckedAt, duration: gatewayDuration }),
      gatewayCursor: relay.requestCursor, setTurnBoundary: relay.setTurnBoundary, gatewaySince, modelSeat, toolTickets,
      /** How long a brokered tool call may take before the broker answers it with a timeout; undefined without a broker. */
      get toolBudgetMs() { return broker?.toolBudgetMs; },
      onGatewayReply(notify: () => void) { gatewayReplies.add(notify); return () => { gatewayReplies.delete(notify); }; },
      get webSearch() { return credentialsConfigured ? gatewaySearch(settings) : undefined; },
      get voice() { return credentialsConfigured ? gatewayVoice(settings, () => modelCatalog) : undefined; },
      browserSearch: localSearch,
      exaSearch: hostedSearch,
      logWebSearch: synthetic || web?.isolatedJob ? undefined : logWebSearch,
      // Pages that refuse plain HTTP clients or render their text with scripts are read in OEP's dedicated Edge.
      webEdge, agentBrowser, searxng, teamsDriver,
      readWebPage: profile ? synthetic?.isolatedJob && synthetic.readWebPage || readPage : undefined,
      readPreviewPage: readPage };
  } catch (error) {
    try { await stop(); }
    catch (cleanup) { throw new AggregateError([error, cleanup], 'Health check and runtime cleanup failed', { cause: error }); }
    throw error;
  }
}
