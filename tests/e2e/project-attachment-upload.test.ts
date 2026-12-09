import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { ExternalExecutor } from '../../apps/adapter/src/runs/external-executor.ts';
import { directCliFixture } from '../fixtures/external-helpers/direct-cli.ts';
import { helperAdapterRuntime } from '../fixtures/external-helpers/memory-cli.ts';
import { guardedFixtureDirectory } from '../project-test-directory.ts';
import { dataDirectory } from './test-data.ts';
import { webAPI } from './web-api.ts';

// A 1x1 PNG, as the composer sends a pasted screenshot: application/octet-stream body, the generated file name.
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const pasted = '貼上的圖片-20261209-142831.png';

test('a pasted image attaches in Claude Code project conversations, and a storage failure is logged by class only', {
  skip: process.platform !== 'win32', timeout: 180_000,
}, async () => {
  const root = mkdtempSync(join(dataDirectory(), 'paste-'));
  // A project folder whose path has spaces, like a folder under the owner's Downloads.
  const project = join(guardedFixtureDirectory('oep paste '), 'Synthetic Downloads', 'ex5 durations');
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, 'durations.py'), 'print("synthetic")\n');
  execFileSync('git', ['init', '--quiet', project], { stdio: 'pipe' });
  const fixture = directCliFixture(root);
  const executor = new ExternalExecutor(root, fixture.launcher);
  await executor.refresh('claude_code', AbortSignal.timeout(30_000));
  const adapter = await startAdapter(root, helperAdapterRuntime(root), () => {}, true, undefined, undefined, { executor });
  try {
    const api = await webAPI(adapter.pairURL());
    const json = async (response: Response, status = 200) => {
      const text = await response.text();
      assert.equal(response.status, status, text);
      return JSON.parse(text);
    };
    const settings = await json(await api.get('/api/settings/external-helpers'));
    const { revision } = settings.find((value: { provider: string }) => value.provider === 'claude_code');
    await json(await api.post('/api/settings/external-helpers', { provider: 'claude_code', revision, enabled: true }));
    const create = async (name: string, model: object, mode?: 'direct' | 'review', orchestrationEnabled = false) => {
      const { revision } = await json(await api.get('/api/agents'));
      const { agent } = await json(await api.post('/api/agents', { name, revision, ...model, orchestrationEnabled,
        ...(mode && { projectFolder: { path: project, mode, classification: 'unclassified', confirm: true } }) }), 201);
      return agent as { id: string; workspaces: { id: string; isDefault: boolean }[] };
    };
    const sessionsOf = (agent: { id: string; workspaces: { id: string; isDefault: boolean }[] }) =>
      `/api/agents/${agent.id}/workspaces/${agent.workspaces.find(({ isDefault }) => isDefault)!.id}/sessions`;
    // The browser opens a new conversation with the assistant's model frozen, then uploads the pasted file.
    const paste = async (sessions: string) => {
      const session = await json(await api.post(sessions, { freezeModel: true }), 201);
      const route = `${sessions}/${session.id}`;
      const response = await api.bytes(route + '/attachments', pasted, new Uint8Array(png));
      return { route, id: session.id as string, response };
    };
    const claude = { modelSource: 'claude_code' };
    const cases = [
      ['Claude Code project orchestrator', await create('Synthetic Claude project orchestrator', claude, 'direct', true)],
      ['Claude Code project, review mode', await create('Synthetic Claude reviewer', claude, 'review')],
      ['Gateway project', await create('Synthetic Gateway project', { defaultModel: 'synthetic' }, 'direct')],
      ['Claude Code without a project', await create('Synthetic Claude assistant', claude)],
    ] as const;
    let helperSession: { route: string; id: string; agent: string } | undefined;
    for (const [label, agent] of cases) {
      const { route, id, response } = await paste(sessionsOf(agent));
      const attachment = await json(response, 201);
      assert.equal(attachment.name, pasted, label);
      assert.equal(attachment.mime, 'image/png', label);
      assert.equal(attachment.bytes, png.length, label);
      const state = await json(await api.get(route + '/state'));
      assert.ok(state.attachments.some((file: { id: string }) => file.id === attachment.id), label);
      helperSession ??= { route, id, agent: agent.id };
    }
    // A file-only backup keeps the conversation record but drops its empty folders; the next paste restores them.
    {
      const sessions = sessionsOf(cases[0][1]);
      const session = await json(await api.post(sessions, { freezeModel: true }), 201);
      const workspace = join(root, 'agents', cases[0][1].id, 'sessions', session.id);
      rmdirSync(join(workspace, 'attachments'));
      rmdirSync(workspace);
      await json(await api.bytes(`${sessions}/${session.id}/attachments`, pasted, new Uint8Array(png)), 201);
    }
    // Main, for comparison.
    const main = await json(await api.get('/api/agents'));
    await json((await paste(sessionsOf(main.agents.find((agent: { id: string }) => agent.id === 'main')))).response, 201);

    // A storage problem still shows the plain message, and the log and Doctor now say which class of problem it was.
    const folder = join(root, 'agents', helperSession!.agent, 'sessions', helperSession!.id, 'attachments');
    for (const name of readdirSync(folder)) unlinkSync(join(folder, name));
    rmdirSync(folder);
    writeFileSync(folder, 'synthetic storage blocker');
    const blocked = await api.bytes(helperSession!.route + '/attachments', pasted, new Uint8Array(png));
    assert.equal(blocked.status, 503);
    assert.equal((await blocked.json()).errorDetail.code, 'upload-storage-unavailable');
    const audit = readFileSync(join(root, 'web-uploads.jsonl'), 'utf8');
    assert.equal(audit.includes(root) || audit.includes(JSON.stringify(root).slice(1, -1)) || audit.includes(pasted), false);
    const entry = JSON.parse(audit.trim().split('\n').at(-1)!);
    assert.deepEqual({ ...entry, at: undefined }, { event: 'attachment-upload-failed', code: 'upload-storage-unavailable',
      issue: 'unsafe-path', stage: 'folder', scope: 'assistant', at: undefined });
    const doctor = await json(await api.post('/api/doctor/v1/status', { area: 'settings' }));
    const values = JSON.stringify(doctor);
    assert.match(values, /"uploadIssue":"unsafe-path"/);
    assert.match(values, /"uploadStage":"folder"/);
    assert.match(values, /"uploadScope":"assistant"/);
    assert.equal(values.includes(root) || values.includes(JSON.stringify(root).slice(1, -1)), false);
    unlinkSync(folder);
    await json(await api.bytes(helperSession!.route + '/attachments', pasted, new Uint8Array(png)), 201);
  } finally { await adapter.close(); }
});
