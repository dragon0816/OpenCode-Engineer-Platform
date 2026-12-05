import { join } from 'node:path';
import { GitEditionError } from '../../../../packages/knowledge/src/git/edition.ts';
import { identifier } from '../../../../packages/knowledge/src/snapshot.ts';
import type { KnowledgeStore } from '../../../../packages/knowledge/src/store.ts';
import { dpapiStorage } from '../opencode/mcp-oauth-storage.ts';
import type { WebStore } from '../runs/web-store.ts';
import { GitRunner } from '../knowledge-git/git.ts';
import { KnowledgeGitError, KnowledgePublisher, type Secrets } from '../knowledge-git/publisher.ts';
import { KnowledgeSubscriber, pollIntervalMs } from '../knowledge-git/subscriber.ts';
import { HttpError } from './errors.ts';
import type { PortableContext } from './knowledge-portable.ts';
import type { WebMessageCode } from './messages.ts';

export const knowledgeGitFolder = 'knowledge-git';
export type KnowledgeGitOptions = { secrets?: Secrets; git?: GitRunner; clock?: () => number; pollMs?: number; freezeSubscriptions?: boolean };

const conflicts = new Set(['knowledge-git-confidential', 'knowledge-git-not-ready', 'knowledge-git-no-remote', 'knowledge-git-stale',
  'knowledge-git-busy', 'knowledge-git-duplicate', 'knowledge-git-not-eligible', 'knowledge-git-signing-key', 'knowledge-git-catalog-unavailable',
  'knowledge-git-subscriptions-frozen']);

function failure(error: unknown): never {
  if (error instanceof HttpError) throw error;
  if (error instanceof KnowledgeGitError || error instanceof GitEditionError) {
    const code = (error.code === 'knowledge-git-invalid' || error.code === 'knowledge-git-signature' ? 'knowledge-git-invalid-input' : error.code) as WebMessageCode;
    throw new HttpError(error.code === 'knowledge-git-not-found' ? 404 : conflicts.has(error.code) ? 409 : 400, code);
  }
  if (error instanceof Error && 'code' in error && (error.code === 'knowledge-package-sensitive')) throw new HttpError(422, 'knowledge-package-sensitive');
  throw new HttpError(500, 'knowledge-git-failed');
}

const vaultOf = (input: Record<string, unknown>) => {
  if (typeof input.vault !== 'string' || !identifier.test(input.vault)) throw new HttpError(400, 'knowledge-git-invalid-input');
  return input.vault;
};
const idOf = (input: Record<string, unknown>) => {
  if (typeof input.id !== 'string' || !/^[a-f0-9]{32}$/.test(input.id)) throw new HttpError(400, 'knowledge-git-invalid-input');
  return input.id;
};

/** Capabilities → Knowledge → publishing method: Git publishing and subscriptions (LAN pilot). */
export function knowledgeGitManagement(root: string, store: WebStore, knowledge: KnowledgeStore, portable: PortableContext,
  options: KnowledgeGitOptions = {}) {
  const folder = join(root, knowledgeGitFolder);
  const secrets = options.secrets ?? dpapiStorage(folder, 'credentials');
  const git = options.git ?? new GitRunner(folder);
  const state = store.knowledgeGit();
  const publisher = new KnowledgePublisher(git, folder, state, knowledge, secrets, portable,
    options.clock ? () => new Date(options.clock!()) : undefined);
  const subscriber = new KnowledgeSubscriber(git, folder, state, knowledge, secrets, options.clock, undefined, options.freezeSubscriptions);
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  let cycle: Promise<void> | undefined;
  const prepareAll = async () => {
    for (const { vault } of state.publishers()) {
      try { await publisher.prepare(vault); } catch { /* shown when the owner opens the publishing view */ }
    }
  };
  const poll = async () => {
    try {
      await prepareAll();
      await publisher.retryQueued();
      await subscriber.checkAll();
    } catch { /* each subscription records its own state */ }
  };
  const schedule = (delay: number) => {
    if (stopped) return;
    timer = setTimeout(() => {
      cycle = poll().finally(() => {
        cycle = undefined;
        // Two minutes with jitter, so devices do not poll in lockstep.
        schedule((options.pollMs ?? pollIntervalMs) + Math.floor(Math.random() * 15_000));
      });
    }, delay);
    timer.unref();
  };
  return {
    publisher, subscriber,
    start(delay = 10_000) { if (!options.freezeSubscriptions && !timer && git.available) schedule(delay); },
    async stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      await cycle;
    },
    /** Called after a review is published locally: commit new editions of knowledge bases with Git publishing enabled. */
    afterLocalPublish: prepareAll,
    async handle(action: string, method: string, body: () => Promise<Record<string, unknown>>, signal?: AbortSignal) {
      try {
        if (method === 'GET' && action === '') {
          return { available: git.available, frozen: options.freezeSubscriptions ?? false,
            signer: state.signer() ? publisher.signer() : null, subscriptions: subscriber.list() };
        }
        if (method !== 'POST') throw new HttpError(404, 'route-not-found');
        const input = await body();
        switch (action) {
          case '/regenerate-key':
            if (input.confirm !== true || Object.keys(input).length !== 1) throw new HttpError(400, 'knowledge-git-invalid-input');
            return publisher.regenerateSigner();
          case '/publisher': {
            const vault = vaultOf(input);
            let prepareError: string | undefined;
            try { await publisher.prepare(vault); }
            catch (error) { prepareError = error instanceof KnowledgeGitError || error instanceof GitEditionError ? error.code : 'knowledge-git-failed'; }
            return { ...publisher.view(vault), ...(prepareError && { prepareError }) };
          }
          case '/configure': {
            const vault = vaultOf(input);
            publisher.configure(vault, input);
            await publisher.prepare(vault);
            return publisher.view(vault);
          }
          case '/disable': return publisher.disable(vaultOf(input));
          case '/publish': {
            const vault = vaultOf(input);
            if (typeof input.revision !== 'string' || !identifier.test(input.revision)) throw new HttpError(400, 'knowledge-git-invalid-input');
            const result = await publisher.publish(vault, input.revision, { signal });
            return { ...result, view: publisher.view(vault) };
          }
          case '/subscribe': return await subscriber.subscribe(input);
          case '/check': {
            const id = idOf(input);
            await subscriber.check(id);
            return subscriber.view(id);
          }
          case '/unsubscribe': return await subscriber.unsubscribe(idOf(input));
          default: throw new HttpError(404, 'route-not-found');
        }
      } catch (error) { failure(error); }
    },
  };
}
