import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ChatService } from '../../../apps/adapter/src/http/chat.ts';
import type { DelegationService } from '../../../apps/adapter/src/runs/delegation.ts';
import { ModelSeat } from '../../../apps/adapter/src/opencode/model-seat.ts';
import { cliArgs } from '../../../apps/adapter/src/runs/external-cli.ts';
import { configuredPathVariable, directExternalHelpers, runHelperProcess } from '../../../apps/adapter/src/runs/external-direct.ts';
import { ExternalExecutor } from '../../../apps/adapter/src/runs/external-executor.ts';
import { WebStore } from '../../../apps/adapter/src/runs/web-store.ts';
import { canonicalWorkspaceDirectory } from '../../../apps/adapter/src/runs/workspace.ts';
import { guardedFixtureDirectory } from '../../project-test-directory.ts';
import { dataDirectory } from '../../e2e/test-data.ts';

/**
 * `transcript` stands in for the OpenCode session of Gateway turns (newest first, as the client lists it); `redact` for
 * the relay's redaction of the Gateway URL and keys.
 */
export async function helperChat(provider: 'codex_cli' | 'claude_code',
  options: { transcript?: () => object[]; redact?: (text: string) => string } = {}) {
  const project = canonicalWorkspaceDirectory(guardedFixtureDirectory('oep-helper-project-'));
  const root = canonicalWorkspaceDirectory(dataDirectory());
  const owner = mkdtempSync(join(root, 'owner-'));
  const launcher = join(owner, 'synthetic.cmd');
  const system = process.env.SystemRoot!;
  const fake = fileURLToPath(new URL('./benchmark-cli.mjs', import.meta.url));
  writeFileSync(launcher, `@"${process.execPath}" "${fake}" ${provider} %*\r\n`);
  const environment = { SystemRoot: system, PATH: join(system, 'System32'), USERPROFILE: owner, APPDATA: owner,
    LOCALAPPDATA: owner, TEMP: owner, TMP: owner, [configuredPathVariable[provider]]: launcher };
  const executor = new ExternalExecutor(root, directExternalHelpers({ environment, search: false }));
  const store = new WebStore(join(root, 'web.sqlite'));
  const alias = 'synthetic';
  const agent = 'synthetic-project';
  const unexpected = () => { throw new Error('External helper requested the gateway'); };
  let gatewayCalls = 0;
  const runtime = {
    alias, aliases: [alias], modelSeat: new ModelSeat(), setTurnBoundary: unexpected, gatewayCursor: unexpected, gatewaySince: unexpected,
    redact: options.redact ?? ((text: string) => text),
    webSearch: () => { gatewayCalls++; return unexpected(); },
    client: { session: { create: async (profile: object) => ({ ...profile, id: randomUUID() }),
      prompt: () => { gatewayCalls++; return unexpected(); } },
    message: { list: async () => {
      if (options.transcript) return { data: options.transcript() };
      gatewayCalls++;
      return unexpected();
    } } },
  };
  const completions = new Map<string, () => void>();
  const audit = join(root, 'timing.jsonl');
  // The benchmark can run this fixture on the base checkout before executeTurn was added.
  const executeTurn = executor.executeTurn?.bind(executor);
  const worker = { requiresReady() {}, executeTurn: executeTurn ??
    ((...args: Parameters<ExternalExecutor['execute']>) => executor.execute(...args)) };
  const chat = new ChatService(store, runtime as unknown as ConstructorParameters<typeof ChatService>[1], root, audit,
    id => { for (const run of store.turns(id)) if (!['running', 'accepted'].includes(run.state)) completions.get(run.id)?.(); },
    store, undefined, { externalWorker: () => worker } as unknown as DelegationService);
  const close = async () => {
    await chat.close();
    store.close();
    for (const directory of [project, root]) {
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  };
  try {
    store.external.ensureTarget(provider);
    store.external.saveSettings({ ...store.external.settings(provider), enabled: true });
    store.createAgent(store.agentCreation(agent, { name: 'Synthetic project' }, () => {}));
    const folders = store.assistantProjects!;
    await folders.configure(agent, { path: project, mode: 'review', classification: 'unclassified', confirm: true },
      seal => store.updateAgent(agent, store.agents().find(({ id }) => id === agent)!.revision, { modelSource: provider }, 'available', false, seal));
    await executor.refresh(provider, new AbortController().signal);
    const create = (agentId = agent) => chat.create('inspector', 'default', alias, undefined, { agentId, workspaceID: store.defaultWorkspace(agentId)! });
    const session = await create();
    const submit = async (text: string, conversation = session, signal?: AbortSignal) => {
      const id = randomUUID();
      const { promise, resolve } = Promise.withResolvers<void>();
      completions.set(id, resolve);
      await chat.submit(conversation, { id, text, attachments: [], workbook: false }, undefined, undefined, undefined, signal);
      return { id, complete: promise.then(() => { completions.delete(id); return store.get(id); }) };
    };
    const native = (delay: number) => runHelperProcess({ file: launcher, args: cliArgs(provider, 'run', undefined, {}), cwd: project,
      environment, signal: new AbortController().signal, input: String(delay) });
    return { project, audit, chat, agent, folders, store, modelSeat: runtime.modelSeat, session, create, submit, close, native,
      ownerProfile: owner, legacy: !executeTurn,
      prompts: () => { try { return readFileSync(join(owner, 'prompts.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as { task: string; resume?: string }); }
        catch { return []; } },
      gatewayCalls: () => gatewayCalls };
  } catch (error) {
    await close();
    throw error;
  }
}
