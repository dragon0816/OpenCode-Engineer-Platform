// Application agent tools (Knowledge pipeline design §5, §6.3): per-assistant repository grants on the Agents page,
// the grant check before any job, read-only tool jobs, queueing instead of runtime-busy, the broker list following
// enabled Applications, and uninstall clearing the grants. Synthetic Application and data only, temporary OEP_DATA_DIR.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { findGit } from '../../apps/adapter/src/knowledge-git/git.ts';
import type { ApplicationToolDefinition } from '../../apps/adapter/src/opencode/broker-mcp.ts';
import { verifyPackage } from '../../apps/adapter/src/plugins/package.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { sampleID, samplePlugin } from '../fixtures/plugins/package.ts';
import { dataDirectory } from './test-data.ts';

const route = '/api/applications/' + sampleID;
const worker = sampleID + '.worker';
const workerSource = readFileSync(new URL('../fixtures/plugins/pipeline-worker.py', import.meta.url));
const tools = [
  { name: 'oep_syn_find', description: 'Finds synthetic notes in one granted repository. It only retrieves.', worker,
    inputSchema: { type: 'object', properties: { kb: { type: 'string' }, sleep: { type: 'number', minimum: 0, maximum: 10 } },
      required: ['kb'], additionalProperties: false },
    repository: { argument: 'kb' }, stage: ['notes.txt'] },
  { name: 'oep_syn_list', description: 'Lists the granted synthetic repositories.', worker,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }, repository: { granted: true }, stage: ['notes.txt'] },
];

test('agent tools: grants on the Agents page, grant check before a job, read-only jobs, queueing and uninstall',
  { skip: !findGit() || process.platform !== 'win32', timeout: 300_000 }, async () => {
    const root = dataDirectory();
    const web = join(root, 'web');
    mkdirSync(web);
    let offered: readonly ApplicationToolDefinition[] = [];
    const runtime = { root, version: '2.3.2', alias: 'synthetic-plugin', aliases: ['synthetic-plugin'], builtInAliases: ['synthetic-plugin'],
      aliasHealth: () => [], redact: (value: string) => value, knowledge: undefined,
      setApplicationTools: (next: readonly ApplicationToolDefinition[]) => { offered = next; },
      endpoint: { request: async () => new Response(null, { status: 503 }) } } as unknown as Runtime;
    const app = await startAdapter(web, runtime, () => {}, false, undefined, undefined, undefined, undefined, async () => [],
      { dataRoot: root, version: '0.8.0' });
    try {
      const launch = new URL(app.pairURL());
      const origin = launch.origin;
      const paired = await fetch(origin + '/api/pair', { method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ ticket: launch.hash.slice(6) }) });
      const cookie = paired.headers.get('set-cookie')!.split(';')[0];
      const { csrf } = await paired.json();
      const request = (path: string, options: { data?: unknown; bytes?: Uint8Array; headers?: Record<string, string> } = {}) => {
        const post = options.data !== undefined || options.bytes !== undefined;
        return fetch(origin + path, { method: post ? 'POST' : 'GET',
          headers: { Cookie: cookie, Origin: origin, 'X-OEP-CSRF': csrf,
            ...(post ? { 'Content-Type': options.bytes ? 'application/octet-stream' : 'application/json' } : {}), ...options.headers },
          body: options.bytes ? Buffer.from(options.bytes) : post ? JSON.stringify(options.data) : undefined });
      };
      const json = async (response: Response, want = 200) => {
        const value = await response.json();
        assert.equal(response.status, want, JSON.stringify(value));
        return value;
      };
      const archive = samplePlugin({ runtime: true, timeoutMs: 60_000, workerSource, format: 'oep.app/v1', agentTools: tools });
      const { token } = await json(await request('/api/applications/preview', { bytes: archive }));
      await json(await request('/api/applications/install', { data: { token } }));
      // The broker list follows enabled Applications.
      assert.deepEqual(offered.map(({ name }) => name), ['oep_syn_find', 'oep_syn_list']);
      const open = async () => await json(await request(`${route}/pages/${sampleID}.page/${verifyPackage(archive).digest}`));
      let page = await open();
      const call = (method: string, params: Record<string, unknown> = {}) =>
        request(route + '/runtime', { data: { method, params }, headers: { 'X-OEP-Plugin': page.token } });
      const job = async (params: Record<string, unknown>) => {
        const started = await json(await call('jobs.start', { worker, ...params }));
        for (;;) {
          const update = await json(await call('jobs.status', { id: started.id }));
          if (update.state !== 'starting' && update.state !== 'running') return update;
          await delay(100);
        }
      };
      const heads: Record<string, string> = {};
      for (const id of ['alpha', 'beta']) {
        await json(await call('repo.create', { id, title: id.toUpperCase(), about: 'Synthetic ' + id }));
        const done = await job({ repo: { id }, input: { op: 'commit', head: null, files: { 'notes.txt': 'notes of ' + id },
          message: 'Import\n\nKind: import\n' } });
        assert.equal(done.state, 'succeeded', JSON.stringify(done));
        heads[id] = done.result.apply.head;
      }

      // No grant yet: no tools for the assistant, and a call is refused before any job starts.
      const tools$ = app.applicationTools!;
      assert.deepEqual(tools$.names('main'), []);
      await assert.rejects(tools$.run('oep_syn_find', { kb: 'alpha' }, 'main', AbortSignal.timeout(30_000)),
        (error: Error & { code?: string }) => error.code === 'tool-unavailable');

      // The Agents page lists the repositories and saves the grant.
      const agents = await json(await request('/api/agents'));
      assert.deepEqual(agents.appRepos.map(({ key }: { key: string }) => key), [`${sampleID}/alpha`, `${sampleID}/beta`]);
      const main = agents.agents.find(({ id }: { id: string }) => id === 'main');
      await json(await request('/api/agents/main', { data: { action: 'edit', revision: main.revision,
        appReads: [`${sampleID}/missing`] } }), 400);
      const saved = await json(await request('/api/agents/main', { data: { action: 'edit', revision: main.revision,
        appReads: [`${sampleID}/alpha`] } }));
      assert.deepEqual(saved.agent?.appReads ?? (await json(await request('/api/agents/main'))).agent.appReads, [`${sampleID}/alpha`]);
      assert.deepEqual(tools$.names('main'), ['oep_syn_find', 'oep_syn_list']);

      // A repository the assistant was not granted is refused before a job starts: while a page job holds the only slot,
      // the refusal comes at once instead of after waiting for the slot.
      const holder = job({ repo: { id: 'beta' }, input: { op: 'sleep', seconds: 4 } });
      await delay(500);
      const refusedAt = Date.now();
      await assert.rejects(tools$.run('oep_syn_find', { kb: 'beta' }, 'main', AbortSignal.timeout(30_000)),
        (error: Error & { code?: string }) => error.code === 'not-granted');
      await assert.rejects(tools$.run('oep_syn_find', { kb: 'alpha', extra: 1 }, 'main', AbortSignal.timeout(30_000)),
        (error: Error & { code?: string }) => error.code === 'tool-input');
      assert.ok(Date.now() - refusedAt < 1_500, 'refused calls neither wait for a slot nor start a job');
      assert.equal((await holder).state, 'succeeded');

      // A granted call runs a read-only job with only the staged paths.
      const found = await tools$.run('oep_syn_find', { kb: 'alpha' }, 'main', AbortSignal.timeout(60_000)) as Record<string, any>;
      assert.deepEqual(found.input, { format: 'oep.app.tool/v1', tool: 'oep_syn_find', repository: 'alpha', head: heads.alpha });
      assert.deepEqual(found.files, ['repo/notes.txt', 'staging.json']);
      assert.equal(found.texts['repo/notes.txt'], 'notes of alpha');
      assert.deepEqual(found.apply, { error: 'runtime-forbidden' });
      assert.deepEqual(found.write, { error: 'runtime-forbidden' });
      assert.equal(Buffer.from(found.read.base64, 'base64').toString(), 'notes of alpha');
      const listed = await tools$.run('oep_syn_list', {}, 'main', AbortSignal.timeout(60_000)) as Record<string, any>;
      assert.deepEqual(listed.input.repositories, [{ id: 'alpha', title: 'ALPHA', about: 'Synthetic alpha', head: heads.alpha }]);
      assert.deepEqual(listed.files, ['repos/alpha/notes.txt', 'staging.json']);

      // Two calls at once and a call while a page job runs wait for a slot instead of failing with runtime-busy.
      const pageJob = job({ repo: { id: 'beta' }, input: { op: 'sleep', seconds: 2 } });
      await delay(300);
      const both = await Promise.all([
        tools$.run('oep_syn_find', { kb: 'alpha', sleep: 1 }, 'main', AbortSignal.timeout(90_000)),
        tools$.run('oep_syn_find', { kb: 'alpha', sleep: 1 }, 'main', AbortSignal.timeout(90_000)),
      ]) as Record<string, any>[];
      assert.deepEqual(both.map(result => result.args.sleep), [1, 1]);
      assert.equal((await pageJob).state, 'succeeded');
      // The wait counts against the caller's budget: a call that cannot get a slot in time is cancelled, not run.
      const blocker = job({ repo: { id: 'beta' }, input: { op: 'sleep', seconds: 3 } });
      await delay(300);
      await assert.rejects(tools$.run('oep_syn_find', { kb: 'alpha' }, 'main', AbortSignal.timeout(500)));
      assert.equal((await blocker).state, 'succeeded');

      // Disabling the Application hides its tools; enabling offers them again.
      await json(await request(`${route}/disable`, { data: {} }));
      assert.deepEqual(offered, []);
      assert.deepEqual(tools$.names('main'), []);
      await json(await request(`${route}/enable`, { data: {} }));
      assert.deepEqual(offered.map(({ name }) => name), ['oep_syn_find', 'oep_syn_list']);
      page = await open();

      // Deleting a repository drops its grants; uninstall drops the rest.
      await json(await request('/api/agents/main', { data: { action: 'edit',
        revision: (await json(await request('/api/agents/main'))).agent.revision, appReads: [`${sampleID}/alpha`, `${sampleID}/beta`] } }));
      await json(await call('repo.delete', { id: 'beta' }));
      const grants = () => {
        using db = new DatabaseSync(join(web, 'web.sqlite'), { readOnly: true });
        return db.prepare('SELECT agent_id, plugin_id, repo_id FROM agent_app_reads ORDER BY repo_id').all().map(row => ({ ...row }));
      };
      assert.deepEqual(grants(), [{ agent_id: 'main', plugin_id: sampleID, repo_id: 'alpha' }]);
      await json(await request(`${route}/uninstall`, { data: {} }));
      assert.deepEqual(grants(), []);
      assert.deepEqual(offered, []);
    } finally { await app.close(); }
  });
