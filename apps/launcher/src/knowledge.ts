import { appendFileSync, lstatSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { knowledgeCompletion, knowledgeModel } from '../../adapter/src/opencode/knowledge-model.ts';
import { startGateway } from '../../adapter/src/opencode/gateway.ts';
import { ocrVision } from '../../adapter/src/opencode/ocr-vision.ts';
import { KnowledgeAsk } from '../../../packages/knowledge/src/ask.ts';
import type { AskRequest } from '../../../packages/knowledge/src/ask.ts';
import { readRepository } from '../../../packages/knowledge/src/repository.ts';
import { KnowledgeStore } from '../../../packages/knowledge/src/store.ts';
import { queryBi, type BiQuery } from '../../../packages/knowledge/src/bi/query.ts';
import { checkDirectory } from '../../adapter/src/runs/workspace.ts';
import { ModelSeat } from '../../adapter/src/opencode/model-seat.ts';

export const knowledgeFile = 'knowledge.sqlite';
type AskScope = { model: string; vaults: readonly string[] };

export function verifyKnowledgePath(path: string) {
  checkDirectory(dirname(path));
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    let stat;
    try { stat = lstatSync(path + suffix); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw error;
    }
    if (!stat.isFile() || stat.nlink !== 1) throw new Error('Knowledge database path is unsafe');
  }
}

function prepareKnowledgeDirectory(path: string) {
  let stat;
  try { stat = lstatSync(path); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  if (!stat) {
    const parent = dirname(path);
    if (parent === path) throw new Error('Knowledge database path is unsafe');
    prepareKnowledgeDirectory(parent);
    mkdirSync(path, { recursive: true });
  }
  checkDirectory(path);
}

export function importKnowledgeRepository(path: string, folder: string, source?: string) {
  const { snapshot, original, digestVerified, sizeVerified } = readRepository(folder, path);
  prepareKnowledgeDirectory(dirname(path));
  verifyKnowledgePath(path);
  const store = new KnowledgeStore(path);
  try {
    const report = store.import(snapshot, original, false, source);
    const active = store.isCurrent(report.vault, report.revision, report.snapshot);
    return { state: report.state, vault: report.vault, tag: snapshot.repository!.tag, revision: report.revision,
      schemaVersion: snapshot.schema.version, active, digestVerified, sizeVerified, cards: report.cards.length,
      sources: report.sources.length, relationships: report.relationships.length, passages: report.passages.length };
  } finally { store.close(); }
}

export async function startKnowledgeRuntime(profile: string, audit: string,
  options: Pick<Parameters<typeof startGateway>[0], 'url' | 'key' | 'alias' | 'fetch' | 'upstream' | 'additionalAlias' | 'invalidModel'> & { aliases: readonly string[] },
  defaultAlias: () => string, modelSeat: ModelSeat) {
  const databaseRoot = dirname(profile);
  const path = join(databaseRoot, knowledgeFile);
  verifyKnowledgePath(path);
  const store = new KnowledgeStore(path);
  let reader: KnowledgeStore | undefined;
  let relay: Awaited<ReturnType<typeof startGateway>> | undefined;
  const close = async () => {
    const results = await Promise.allSettled([relay?.close()]);
    reader?.close();
    store.close();
    if (results.some((result) => result.status === 'rejected')) throw new Error('Knowledge services could not close');
  };
  try {
    relay = await startGateway({ ...options, web: true,
      trace: (row) => appendFileSync(join(audit, 'knowledge-gateway.jsonl'), JSON.stringify(row) + '\n') });
    const queryStore = reader = new KnowledgeStore(path, true);
    const benchmarks = new Map<string, KnowledgeAsk>();
    // MCP asks already hold the OpenCode turn's model seat.
    const nested = new ModelSeat(1);
    const scoped = new Map<string, KnowledgeAsk>();
    function updateModels() {
      for (const alias of benchmarks.keys()) {
        if (!options.aliases.includes(alias)) { benchmarks.delete(alias); scoped.delete(alias); }
      }
      for (const alias of options.aliases) {
        if (benchmarks.has(alias)) continue;
        const model = knowledgeModel(relay!, alias);
        benchmarks.set(alias, new KnowledgeAsk(queryStore, (question, evidence, signal, repair) =>
          modelSeat.run(() => model(question, evidence, signal, repair), signal)));
        scoped.set(alias, new KnowledgeAsk(queryStore, model));
      }
    }
    updateModels();
    const scopedAsk = async (input: AskRequest, signal: AbortSignal, resolve: () => AskScope | undefined, inTurn = false,
      beforeRequest?: () => void) => {
      const model = resolve()?.model;
      const service = model && scoped.get(model);
      const authorized = () => {
        const scope = resolve();
        return Boolean(scope && scope.model === model && scope.vaults.includes(input.vault));
      };
      if (!service || !authorized()) return { state: 'abstain', reason: 'vault-unavailable' } as const;
      const limited = beforeRequest && model ? new KnowledgeAsk(queryStore, knowledgeModel(relay!, model, beforeRequest)) : service;
      return (inTurn ? nested : modelSeat).run(() => limited.ask(input, signal, undefined, authorized), signal);
    };
    const biBindings = (vaults: readonly string[]) => vaults.flatMap(vault => {
      const publication = queryStore.biModelPublication(vault);
      return publication ? [publication] : [];
    });
    const scopedBi = (input: BiQuery, signal: AbortSignal, resolve: () => AskScope | undefined) => {
      signal.throwIfAborted();
      const current = resolve();
      const publication = current?.vaults.includes(input.vault) && queryStore.biModelPublication(input.vault);
      const snapshot = publication && queryStore.assistantSnapshot(input.vault, publication.revision);
      if (!snapshot || !publication || !queryStore.isCurrent(input.vault, publication.revision, publication.hash)) {
        return { state: 'abstain', reason: 'vault-unavailable' };
      }
      return { vault: input.vault, revision: publication.revision, snapshotHash: publication.hash, ...queryBi(snapshot, input) };
    };
    return { get ask() { return benchmarks.get(defaultAlias())!; }, scopedAsk, scopedBi, biBindings, benchmarks, updateModels,
      protectUpstream: relay.protectUpstream, reviewStore: store, overview: () => queryStore.overview(),
      ocrVision: ocrVision(relay, modelSeat, options.aliases, defaultAlias),
      propose: (prompt: string, input: unknown, signal: AbortSignal, model = defaultAlias(), beforeRequest?: () => void,
        maxTokens?: number, timeoutMs?: number) =>
        modelSeat.run(() => knowledgeCompletion(relay!, benchmarks.has(model) ? model : defaultAlias(), prompt, input, signal,
          beforeRequest, maxTokens, undefined, timeoutMs), signal),
      workflowInTurn: (prompt: string, input: unknown, signal: AbortSignal, model: string, beforeRequest?: () => void, maxTokens?: number) =>
        nested.run(() => knowledgeCompletion(relay!, model, prompt, input, signal, beforeRequest, maxTokens), signal),
      close };
  } catch (error) {
    try { await close(); }
    catch (cleanup) { throw new AggregateError([error, cleanup], 'Knowledge startup and cleanup failed'); }
    throw error;
  }
}
