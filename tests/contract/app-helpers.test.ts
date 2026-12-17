// helpers.list and helpers.run for Application pages (design KNOWLEDGE_PIPELINE_APP §6.2, requirements R1 and R2).
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { writeTree } from '../../apps/adapter/src/plugins/app-files.ts';
import { JobOutputs } from '../../apps/adapter/src/plugins/job-staging.ts';
import { AppRepositories } from '../../apps/adapter/src/plugins/repositories.ts';
import { PluginRuntime } from '../../apps/adapter/src/plugins/runtime.ts';
import { PluginError } from '../../apps/adapter/src/plugins/zip.ts';
import { AttachmentService } from '../../apps/adapter/src/runs/attachments.ts';
import { Dispatcher } from '../../apps/adapter/src/runs/dispatcher.ts';
import { appHelperTimeoutMs, ExternalDelegations } from '../../apps/adapter/src/runs/external-delegations.ts';
import { ExternalExecutor, type ExternalLauncher } from '../../apps/adapter/src/runs/external-executor.ts';
import { ExternalSources, maxExternalInput } from '../../apps/adapter/src/runs/external-sources.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import { canonicalWorkspaceDirectory } from '../../apps/adapter/src/runs/workspace.ts';

const provider = 'codex_cli';
const plugin = 'example.helperapp';
type Scenario = (context: { work: string; inputs: string; prompt: string; signal: AbortSignal }) => Promise<number | null> | number | null;

async function setup(options: { login?: () => Promise<{ exit: number | null; stdout: string }>; version?: (signal: AbortSignal) => Promise<void>;
  timeoutMs?: number } = {}) {
  const folder = canonicalWorkspaceDirectory(mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), 'oep-app-helper-')));
  const store = new WebStore(join(folder, 'web.sqlite'));
  const dispatcher = new Dispatcher(store.workItems);
  const sources = new ExternalSources(store, { attachments: new AttachmentService(store), workspace: () => folder }, folder);
  let scenario: Scenario = () => 0;
  const seen: { prompt: string; inputs: string[]; timeoutMs?: number }[] = [];
  const launcher: ExternalLauncher = {
    async connect(_provider, signal) {
      await options.version?.(signal);
      return {
        async probe(args: string[]) {
          if (args[0] === '--version') return { exit: 0, members: 1, orphans: 0, stdout: 'codex-cli 0.180.0' };
          const login = await (options.login?.() ?? { exit: 0, stdout: 'Logged in using ChatGPT' });
          return { ...login, members: 1, orphans: 0 };
        },
        async run(_args: string[], { work, inputs, prompt }: { work: { root: string }; inputs: { root: string }; prompt: string },
          signal: AbortSignal, release: () => Promise<void>, timeoutMs?: number) {
          const list = (root: string, prefix = ''): string[] => readdirSync(join(root, prefix), { withFileTypes: true })
            .flatMap(entry => entry.isDirectory() ? list(root, prefix + entry.name + '/') : [prefix + entry.name]);
          seen.push({ prompt, inputs: list(inputs.root).sort(), timeoutMs });
          await release();
          const exit = await scenario({ work: work.root, inputs: inputs.root, prompt, signal });
          return { exit, members: 1, orphans: 0, stdout: exit === 0 ? [{ type: 'thread.started' }, { type: 'turn.started' },
            { type: 'item.completed', item: { type: 'agent_message', text: 'Synthetic helper reply' } }, { type: 'turn.completed' },
          ].map(event => JSON.stringify(event)).join('\n') : '' };
        },
      } as never;
    },
  };
  const delegations = new ExternalDelegations(store, dispatcher, sources, () => {}, { executor: new ExternalExecutor(folder, launcher),
    ...(options.timeoutMs && { appHelperTimeoutMs: options.timeoutMs }) });
  const registry = { current: () => true, onDeactivate: undefined } as unknown as ConstructorParameters<typeof PluginRuntime>[0];
  const repositories = new AppRepositories(folder);
  const outputs = new JobOutputs(folder);
  const runtime = new PluginRuntime(registry, folder, undefined, () => { throw new Error('unused'); }, undefined, undefined, undefined,
    { helpers: delegations, repositories, outputs });
  const grant = (id = plugin) => ({ id, generation: 'g', owner: 'o', page: id + '.page', sources: new Map(), stop: new AbortController(),
    plugin: { manifest: { permissions: { operations: [], dataScope: 'plugin-workspace' }, components: {} } } });
  const call = runtime.call.bind(runtime) as (grant: unknown, method: string, params: Record<string, unknown>, job?: unknown,
    client?: AbortSignal) => Promise<Record<string, unknown>>;
  await repositories.create(plugin, { id: 'example-kb', title: 'Synthetic KB' });
  const repo = join(folder, 'plugin-data', plugin, 'repos', 'example-kb');
  mkdirSync(join(repo, 'skill'), { recursive: true });
  mkdirSync(join(repo, '.index', 'text'), { recursive: true });
  writeFileSync(join(repo, 'skill', 'SKILL.md'), '---\nname: synthetic\n---\nMake one card.\n');
  writeFileSync(join(repo, '.index', 'text', 'a'.repeat(64) + '.txt'), 'Synthetic rendition text.\n');
  const close = async () => {
    await delegations.close();
    await dispatcher.close();
    store.close();
    rmSync(folder, { recursive: true, force: true });
  };
  const helper = () => {
    const id = randomUUID();
    store.createAgent(store.agentCreation(id, { name: 'Synthetic card helper', modelSource: provider }, () => {}));
    store.external.saveSettings({ ...store.external.settings(provider), enabled: true });
    return id;
  };
  return { folder, store, delegations, runtime, outputs, grant, call, repo, close, helper, seen, setScenario: (next: Scenario) => { scenario = next; } };
}

const refused = (code: string) => (error: unknown) => error instanceof PluginError && error.code === code;
/** A helper failure as the page sees it (R2): a code with `params { helper, failure, reason? }`. */
const helperFailed = (code: string, params: Record<string, unknown>) => (error: unknown) => {
  assert.ok(error instanceof PluginError, String(error));
  assert.equal(error.code, code);
  assert.deepEqual(error.params, params);
  return true;
};
const inputs = { repo: { id: 'example-kb', paths: ['skill/SKILL.md', '.index/text'] } };

test('helpers.run stages repository paths and output handles and returns the helper\'s Markdown files as a handle', async () => {
  const context = await setup();
  try {
    const id = context.helper();
    await context.delegations.refresh(provider);
    const page = context.grant();
    assert.deepEqual((await context.call(page, 'helpers.list', {})).helpers, [{ id, label: 'Synthetic card helper', provider, ready: true }]);
    context.setScenario(({ work }) => {
      mkdirSync(join(work, 'output', 'cards'), { recursive: true });
      writeFileSync(join(work, 'output', 'cards', 'x100-overview.md'), '# Card A\n');
      writeFileSync(join(work, 'output', 'second.md'), '# Card B\n');
      writeFileSync(join(work, 'output', 'notes.txt'), 'not a card');
      writeFileSync(join(work, 'stray.md'), 'outside the output folder');
      return 0;
    });
    const first = await context.call(page, 'helpers.run', { helper: id, prompt: 'Synthetic runner prompt', inputs });
    assert.ok(first.output, JSON.stringify(first));
    assert.deepEqual(first.files, [{ path: 'cards/x100-overview.md', bytes: 9 }, { path: 'second.md', bytes: 9 }]);
    assert.match(String(first.output), /^[a-f\d-]{36}$/);
    assert.deepEqual(context.seen[0].inputs, ['repo/dot-index/text/' + 'a'.repeat(64) + '.txt', 'repo/skill/SKILL.md']);
    assert.match(context.seen[0].prompt, /oep-inputs\/repo\/skill\/SKILL\.md/, 'the helper is told the staged names');
    assert.match(context.seen[0].prompt, /^Synthetic runner prompt/);
    assert.match(context.seen[0].prompt, /output\//);
    // The cap is the run's own ten-minute signal, not a CLI deadline.
    assert.equal(context.seen[0].timeoutMs, undefined);
    assert.equal(appHelperTimeoutMs, 600_000);
    // The output handle is staged for the next run, and only for this Application.
    context.setScenario(({ work }) => { mkdirSync(join(work, 'output')); writeFileSync(join(work, 'output', 'c.md'), 'C'); return 0; });
    const second = await context.call(page, 'helpers.run', { helper: id, prompt: 'Again', inputs: { outputs: [first.output] } });
    assert.deepEqual(context.seen[1].inputs, [`outputs/${first.output}/cards/x100-overview.md`, `outputs/${first.output}/second.md`]);
    const saved = context.outputs.path(plugin, second.output);
    assert.deepEqual(readdirSync(saved), ['c.md']);
    assert.equal(readFileSync(join(saved, 'c.md'), 'utf8'), 'C');
    await assert.rejects(context.call(context.grant('example.other'), 'helpers.run', { helper: id, prompt: 'x', inputs: { outputs: [first.output] } }),
      refused('runtime-forbidden'));
    // A worker job cannot call it: it is a page call.
    await assert.rejects(context.call(page, 'helpers.run', { helper: id, prompt: 'x', inputs }, { signal: new AbortController().signal }),
      refused('runtime-forbidden'));
  } finally { await context.close(); }
});

test('helpers.run takes only repository paths and handles, never .git, links or escapes', async () => {
  const context = await setup();
  try {
    const id = context.helper();
    await context.delegations.refresh(provider);
    const page = context.grant();
    const run = (params: Record<string, unknown>) => context.call(page, 'helpers.run', { helper: id, prompt: 'x', ...params });
    await assert.rejects(run({ inputs: {} }), refused('runtime-input'));
    await assert.rejects(run({ inputs: { bytes: 'page bytes' } }), refused('runtime-input'));
    await assert.rejects(run({ inputs, extra: true }), refused('runtime-input'));
    for (const path of ['skill/../../other', '../outside', '/abs', 'nul.txt', 'C:/x']) {
      await assert.rejects(run({ inputs: { repo: { id: 'example-kb', paths: [path] } } }), refused('runtime-input'), path);
    }
    for (const path of ['.git/config', 'skill/.GIT', '.gitmodules']) {
      await assert.rejects(run({ inputs: { repo: { id: 'example-kb', paths: [path] } } }), refused('runtime-forbidden'), path);
    }
    await assert.rejects(run({ inputs: { repo: { id: '../example-kb', paths: ['skill'] } } }), refused('runtime-input'));
    await assert.rejects(run({ inputs: { repo: { id: 'missing-kb', paths: ['skill'] } } }), refused('runtime-forbidden'));
    await assert.rejects(run({ inputs: { outputs: [randomUUID()] } }), refused('runtime-forbidden'));
    await assert.rejects(run({ inputs: { outputs: ['not-a-handle'] } }), refused('runtime-input'));
    // A folder with a junction inside is refused, and a .git folder inside a staged folder too.
    const outside = mkdtempSync(join(context.folder, 'outside-'));
    writeFileSync(join(outside, 'secret.txt'), 'outside the repository');
    symlinkSync(outside, join(context.repo, 'skill', 'linked'), 'junction');
    await assert.rejects(run({ inputs: { repo: { id: 'example-kb', paths: ['skill'] } } }), refused('runtime-forbidden'));
    await assert.rejects(run({ inputs: { repo: { id: 'example-kb', paths: ['skill/linked/secret.txt'] } } }), refused('runtime-forbidden'));
    rmSync(join(context.repo, 'skill', 'linked'));
    mkdirSync(join(context.repo, 'cards', '.git'), { recursive: true });
    writeFileSync(join(context.repo, 'cards', '.git', 'HEAD'), 'ref');
    await assert.rejects(run({ inputs: { repo: { id: 'example-kb', paths: ['cards'] } } }), refused('runtime-forbidden'));
    assert.equal(context.seen.length, 0, 'no refused call started the helper');
  } finally { await context.close(); }
});

test('helpers.run keeps helper file names with spaces and any language; a name no folder can hold is output-invalid', async () => {
  const context = await setup();
  try {
    const id = context.helper();
    await context.delegations.refresh(provider);
    const page = context.grant();
    // The helper's returned files as appHelperRun hands them over (the staged copy has its own, stricter name rule).
    let returned: { path: string; bytes: Buffer }[] = [];
    context.delegations.appHelperRun = async () => ({ files: returned });
    const card = Buffer.from('# Synthetic card\n');
    returned = [{ path: '量測 筆記/筆記.md', bytes: card }, { path: 'Card One.md', bytes: card }, { path: 'card one.md', bytes: card }];
    const done = await context.call(page, 'helpers.run', { helper: id, prompt: 'Synthetic prompt', inputs });
    assert.deepEqual(done.files, [{ path: '量測 筆記/筆記.md', bytes: 17 }, { path: 'Card One.md', bytes: 17 }, { path: 'card one-2.md', bytes: 17 }]);
    assert.deepEqual(readdirSync(context.outputs.path(plugin, String(done.output))).sort(), ['Card One.md', 'card one-2.md', '量測 筆記']);
    // Reserved, Git metadata and escaping names are the helper's output failing, not the page's input.
    for (const path of ['con.md', 'notes/.git/x.md', '../escape.md', 'trailing.md.']) {
      returned = [{ path, bytes: card }];
      await assert.rejects(context.call(page, 'helpers.run', { helper: id, prompt: 'Synthetic prompt', inputs }),
        helperFailed('helper-failed', { helper: id, failure: 'output-invalid' }), path);
    }
  } finally { await context.close(); }
});

test('writeTree maps names that differ only in case and refuses reserved names and escapes', () => {
  const folder = mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), 'oep-write-tree-'));
  try {
    const file = (path: string) => ({ path, bytes: Buffer.from('x') });
    const written = writeTree(join(folder, 'a'), [file('Card.md'), file('card.md'), file('CARD.md'), file('notes/Card.md'), file('Notes/card.md')]);
    assert.deepEqual(written.map(({ path }) => path), ['Card.md', 'card-2.md', 'CARD-3.md', 'notes/Card.md', 'Notes/card-2.md']);
    assert.deepEqual(readdirSync(join(folder, 'a')).sort(), ['CARD-3.md', 'Card.md', 'card-2.md', 'notes']);
    for (const bad of ['con.md', 'COM0.md', 'lpt¹.md', 'conin$', '../escape.md', 'a/./b.md', 'trailing.', '.git/config', 'x:y.md']) {
      assert.throws(() => writeTree(join(folder, 'b-' + randomUUID()), [file(bad)]),
        (error: unknown) => error instanceof PluginError && ['runtime-input', 'runtime-forbidden'].includes(error.code), bad);
    }
    // A file and a folder of the same name (in any case) cannot both exist.
    assert.throws(() => writeTree(join(folder, 'c'), [file('part.md'), file('PART.md/inner.md')]), refused('runtime-input'));
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

test('helpers.run failures are typed codes (R2): secret, input limit, no output, helper gone mid-run, timeout, cancel', async () => {
  const context = await setup({ timeoutMs: 10_000 });
  try {
    const id = context.helper();
    await context.delegations.refresh(provider);
    const page = context.grant();
    const run = (client?: AbortSignal, extra: Record<string, unknown> = {}) =>
      context.call(page, 'helpers.run', { helper: id, prompt: 'Synthetic prompt', inputs, ...extra }, undefined, client);
    // The existing secret check and input limit stay.
    writeFileSync(join(context.repo, 'skill', 'key.md'), ['-----BEGIN', 'RSA PRIVATE KEY-----'].join(' ') + '\nsynthetic\n');
    await assert.rejects(run(undefined, { inputs: { repo: { id: 'example-kb', paths: ['skill'] } } }), helperFailed('helper-failed', { helper: id, failure: 'secret' }));
    rmSync(join(context.repo, 'skill', 'key.md'));
    writeFileSync(join(context.repo, 'large.txt'), Buffer.alloc(maxExternalInput + 1, 0x61));
    await assert.rejects(run(undefined, { inputs: { repo: { id: 'example-kb', paths: ['large.txt'] } } }), helperFailed('helper-failed', { helper: id, failure: 'input-limit' }));
    rmSync(join(context.repo, 'large.txt'));
    assert.equal(context.seen.length, 0);
    // No Markdown in output/.
    context.setScenario(() => 0);
    await assert.rejects(run(), helperFailed('helper-failed', { helper: id, failure: 'output-missing' }));
    // The helper is turned off while it runs: a typed unavailable failure with the helper's reason.
    context.setScenario(() => {
      context.store.external.saveSettings({ ...context.store.external.settings(provider), enabled: false });
      return 0;
    });
    await assert.rejects(run(), helperFailed('helper-failed', { helper: id, failure: 'unavailable', reason: 'disabled' }));
    await assert.rejects(run(), helperFailed('helper-failed', { helper: id, failure: 'unavailable', reason: 'disabled' }));
    context.store.external.saveSettings({ ...context.store.external.settings(provider), enabled: true });
    // A helper process that fails.
    context.setScenario(() => 3);
    await assert.rejects(run(), helperFailed('helper-failed', { helper: id, failure: 'failed' }));
    // The run's own cap ends it as a timeout; a page that goes away ends it as cancelled.
    const waitForAbort = ({ signal }: { signal: AbortSignal }) => new Promise<null>(resolve => {
      if (signal.aborted) resolve(null);
      signal.addEventListener('abort', () => resolve(null), { once: true });
    });
    context.setScenario(waitForAbort);
    await assert.rejects(run(), helperFailed('helper-failed', { helper: id, failure: 'timeout' }));
    const client = new AbortController();
    const pending = run(client.signal);
    setTimeout(() => client.abort(), 200);
    await assert.rejects(pending, helperFailed('helper-failed', { helper: id, failure: 'cancelled' }));
    const retired = context.grant();
    const ended = context.call(retired, 'helpers.run', { helper: id, prompt: 'x', inputs });
    setTimeout(() => retired.stop.abort('cancelled'), 200);
    await assert.rejects(ended, helperFailed('helper-failed', { helper: id, failure: 'cancelled' }));
    // An unknown helper, and an assistant that is not Claude Code or Codex.
    const unknown = randomUUID();
    await assert.rejects(context.call(page, 'helpers.run', { helper: unknown, prompt: 'x', inputs }), helperFailed('helper-missing', { helper: unknown, failure: 'unavailable', reason: 'missing' }));
  } finally { await context.close(); }
});

test('helpers.list reports checking only while a check runs, and probe timeouts and failures as such (R1)', async () => {
  let block: PromiseWithResolvers<void> | undefined;
  let mode: 'ok' | 'throw' | 'hang' = 'ok';
  let login: 'ok' | 'hang' | 'garbled' | 'out' = 'ok';
  const context = await setup({
    version: async (signal) => {
      if (block) await block.promise;
      if (mode === 'throw') throw new Error('synthetic start failure');
      if (mode === 'hang') await new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    },
    login: async () => login === 'hang' ? { exit: null, stdout: '' } : login === 'garbled' ? { exit: 2, stdout: '' } :
      login === 'out' ? { exit: 1, stdout: 'Not logged in' } : { exit: 0, stdout: 'Logged in using ChatGPT' },
  });
  try {
    const id = context.helper();
    const page = context.grant();
    const reason = async (recheck = false) => {
      const [entry] = (await context.call(page, 'helpers.list', recheck ? { recheck } : {})).helpers as { id: string; reason?: string; ready: boolean }[];
      assert.equal(entry.id, id);
      return entry.ready ? 'ready' : entry.reason;
    };
    // Never checked: a check starts and the helper is checking while it runs, and only then.
    block = Promise.withResolvers();
    assert.equal(await reason(), 'checking');
    block.resolve();
    block = undefined;
    await context.delegations.refresh(provider);
    assert.equal(await reason(), 'ready');
    mode = 'hang';
    await context.delegations.refresh(provider, AbortSignal.timeout(100));
    assert.equal(await reason(), 'probe-timeout');
    mode = 'throw';
    await context.delegations.refresh(provider);
    assert.equal(await reason(), 'probe-failed');
    mode = 'ok';
    login = 'hang';
    await context.delegations.refresh(provider);
    assert.equal(await reason(), 'probe-timeout', 'a login probe that ran out of time is not signed-out');
    login = 'garbled';
    await context.delegations.refresh(provider);
    assert.equal(await reason(), 'probe-failed');
    login = 'out';
    await context.delegations.refresh(provider);
    assert.equal(await reason(), 'signed-out');
    await assert.rejects(context.call(page, 'helpers.run', { helper: id, prompt: 'x', inputs }), helperFailed('helper-signed-out', { helper: id, failure: 'unavailable', reason: 'signed-out' }));
    // 重新檢查: the recheck probes again, and the helper is checking until it ends.
    login = 'ok';
    block = Promise.withResolvers();
    assert.equal(await reason(true), 'checking');
    block.resolve();
    block = undefined;
    for (let tries = 0; tries < 50 && context.delegations.checking(provider); tries++) await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(await reason(), 'ready');
    context.store.external.saveSettings({ ...context.store.external.settings(provider), enabled: false });
    assert.equal(await reason(), 'disabled');
  } finally { await context.close(); }
});

test('helpers.list offers Claude Code and Codex assistants only', async () => {
  const context = await setup();
  try {
    const id = context.helper();
    context.store.createAgent(context.store.agentCreation(randomUUID(), { name: 'Synthetic Gemini', modelSource: 'gemini_cli' }, () => {}));
    await context.delegations.refresh(provider);
    const listed = (await context.call(context.grant(), 'helpers.list', {})).helpers as { id: string }[];
    assert.deepEqual(listed.map(entry => entry.id), [id]);
    await assert.rejects(context.call(context.grant(), 'helpers.list', { recheck: 'yes' }), refused('runtime-input'));
  } finally { await context.close(); }
});
