// Review fixes for chat message cards (2026-12-11), on the page modules themselves: the external content warning on
// terminal cards, `lang:filename` fences, a card's status line when polling fails or no exit code came, and previews
// evicted from the cache letting their object URLs go. Synthetic data only.
import assert from 'node:assert/strict';
import { test } from 'node:test';

const storage = new Map<string, string>([['oep.locale', 'en']]);
Object.assign(globalThis, { localStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value) } });
const web = <T>(path: string) => import(new URL('../../apps/web/src/' + path, import.meta.url).href) as Promise<T>;
type View = { id?: string; status: string; exitCode?: number; error?: string; pollError?: unknown };
type Item = { id: string; role: string; runId?: string; createdAt?: number; tools?: { name: string }[] };
const { externalTurns, fromExternalContent } = await web<{
  externalTurns: (state: { runs?: object[]; transcript?: Item[]; attachments?: object[] }) => Set<string>;
  fromExternalContent: (item: Item, turns: Set<string>) => boolean;
}>('external-turns.js');
const { codeLanguage, fenceFileName } = await web<{
  codeLanguage: (language: string) => { language: string; label: string; extension: string } | undefined;
  fenceFileName: (language: string, info: string) => string | undefined;
}>('code-card.js');
const block = await web<{
  commandStatusText: (view: View) => unknown;
  pollCommandRun: (entry: { view: View; failures?: number }, options: { fetchView: (id?: string) => Promise<View>;
    draw: (view: View) => void; wait?: () => Promise<void> }) => Promise<void>;
  pollFailures: number;
}>('command-block.js');
const { pollCommandRun, pollFailures } = block;
const { errorText } = await web<{ errorText: (error: unknown) => unknown }>('api.js');
const { resolveText } = await web<{ resolveText: (value: unknown) => string }>('i18n.js');
const commandStatusText = (view: View) => resolveText(block.commandStatusText(view));
type Preview = { button: { isConnected: boolean }; objectURL?: Promise<string> };
const { evictMedia } = await web<{
  evictMedia: (entries: Map<string, Preview>, limit: number, keep: string, revoke: (url: string) => void) => void;
}>('chat-media.js');

test('terminal cards warn on replies whose turn read external content, and are unsure turns too', () => {
  const transcript = [
    { id: 'u1', role: 'user', runId: 'plain', createdAt: 10 },
    { id: 'a1', role: 'assistant', runId: 'plain', createdAt: 11, tools: [] },
    { id: 'u2', role: 'user', runId: 'web', createdAt: 20 },
    { id: 'a2', role: 'assistant', runId: 'web', createdAt: 21, tools: [{ name: 'oep_web_read' }] },
    { id: 'u3', role: 'user', runId: 'local', createdAt: 30 },
    { id: 'a3', role: 'assistant', runId: 'local', createdAt: 31, tools: [{ name: 'oep_file_write' }, { name: 'oep_list_specialists' }] },
    { id: 'u4', role: 'user', runId: 'mail', createdAt: 40 },
    { id: 'a4', role: 'assistant', runId: 'mail', createdAt: 41, tools: [{ name: 'synthetic_outlook_read_mail' }] },
    { id: 'u5', role: 'user', runId: 'attached', createdAt: 50 },
    { id: 'a5', role: 'assistant', runId: 'attached', createdAt: 51 },
    { id: 'u6', role: 'user', runId: 'helper', createdAt: 60 },
    { id: 'helper-external-reply', role: 'assistant', runId: 'helper', createdAt: 61 },
    { id: 'a7', role: 'assistant', createdAt: 70 },
    { id: 'u8', role: 'user', runId: 'custom', createdAt: 80 },
    { id: 'a8', role: 'assistant', runId: 'custom', createdAt: 81, tools: [{ name: 'oep_custom_' + '0'.repeat(32) + '_oep_file_write' }] },
    // OEP's own content only: its bundled help, its redacted diagnostics, the owner's masked secret entry and a proposal's
    // state (company test PC, 1.0.60: a Gateway reply that only searched the help got the note).
    { id: 'u9', role: 'user', runId: 'own', createdAt: 90 },
    { id: 'a9', role: 'assistant', runId: 'own', createdAt: 91, tools: [{ name: 'oep_docs_search' }, { name: 'oep_doctor_status' },
      { name: 'oep_request_secret' }, { name: 'oep_proposal_status' }] },
    // Another MCP server's tool that only ends with an OEP name is not OEP's own (exact names only).
    { id: 'u10', role: 'user', runId: 'spoof', createdAt: 100 },
    { id: 'a10', role: 'assistant', runId: 'spoof', createdAt: 101, tools: [{ name: 'synthetic-mcp_oep_docs_search' }] },
  ];
  const runs = [{ id: 'plain' }, { id: 'web' }, { id: 'local' }, { id: 'mail' }, { id: 'attached' }, { id: 'helper', external: true },
    { id: 'custom' }, { id: 'own' }, { id: 'spoof' }];
  const turns = externalTurns({ runs, transcript, attachments: [{ createdAt: 45, kind: 'reference' }] });
  const warned = transcript.filter(item => item.role === 'assistant' && fromExternalContent(item, turns)).map(item => item.id);
  assert.deepEqual(warned, ['a2', 'a4', 'a5', 'helper-external-reply', 'a7', 'a8', 'a10']);
  assert.deepEqual([...externalTurns({})], []);
});

test('a lang:filename fence keeps its language and names its file', () => {
  assert.deepEqual(codeLanguage('yaml:config.yml'), { language: 'yaml', label: 'YAML', extension: 'yaml' });
  assert.deepEqual(codeLanguage('Python:app.py'), { language: 'python', label: 'Python', extension: 'py' });
  assert.equal(fenceFileName('yaml:config.yml', ''), 'config.yml');
  assert.equal(codeLanguage('unknown:file.txt'), undefined);
});

test('a terminal card says why there is no exit code and shows the polling error after five failures', async () => {
  assert.equal(commandStatusText({ status: 'done', exitCode: 0 }), 'Exit code 0');
  assert.equal(commandStatusText({ status: 'stopped', error: 'terminal-stopped' }), 'Stopped before the command gave an exit code.');
  assert.equal(commandStatusText({ status: 'failed' }), 'The command ended without an exit code.');
  for (const view of [{ status: 'stopped' }, { status: 'failed' }, { status: 'stopped', error: 'terminal-stopped' }]) {
    assert.doesNotMatch(commandStatusText(view), /Exit code\s*$/, JSON.stringify(view));
  }

  const drawn: View[] = [];
  let asked = 0;
  const entry: { view: View } = { view: { id: 'synthetic-run', status: 'running' } };
  await pollCommandRun(entry, { wait: async () => {}, draw: view => drawn.push(view),
    fetchView: async () => { asked++; throw new Error('Synthetic network failure'); } });
  assert.equal(asked, pollFailures);
  assert.equal(entry.view.status, 'failed');
  // The page's own message for a failed request, the same one every other request shows.
  const failure = resolveText(errorText(new Error('Synthetic network failure')));
  assert.ok(failure);
  assert.equal(resolveText(entry.view.pollError), failure);
  assert.equal(commandStatusText(entry.view), failure);
  assert.equal(drawn.at(-1), entry.view);

  // Failures that are not in a row start the count again.
  let call = 0;
  const flaky: { view: View } = { view: { id: 'synthetic-run', status: 'running' } };
  await pollCommandRun(flaky, { wait: async () => {}, draw: () => {}, fetchView: async () => {
    call++;
    if (call === 12) return { id: 'synthetic-run', status: 'done', exitCode: 0 };
    if (call % 4 === 0) return { id: 'synthetic-run', status: 'running' };
    throw new Error('Synthetic blip');
  } });
  assert.equal(flaky.view.status, 'done');
});

test('previews evicted from the cache revoke their object URLs and keep previews still on the page', async () => {
  const revoked: string[] = [];
  const entries = new Map<string, Preview>([
    ['shown', { button: { isConnected: true }, objectURL: Promise.resolve('blob:synthetic-shown') }],
    ['gone', { button: { isConnected: false }, objectURL: Promise.resolve('blob:synthetic-gone') }],
    ['failed', { button: { isConnected: false }, objectURL: Promise.reject(new Error('synthetic')) }],
    ['new', { button: { isConnected: false } }],
  ]);
  evictMedia(entries, 2, 'new', url => revoked.push(url));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([...entries.keys()], ['shown', 'new']);
  assert.deepEqual(revoked, ['blob:synthetic-gone']);
  evictMedia(entries, 1, 'new', url => revoked.push(url));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([...entries.keys()], ['new']);
  assert.deepEqual(revoked, ['blob:synthetic-gone', 'blob:synthetic-shown']);
});

test('only exact OEP tool names get an OEP label or a Workflow card; custom and external tools keep their own names', async () => {
  const { ownToolKey, plainToolName, workflowToolName } = await web<{
    ownToolKey: (name: string) => string; plainToolName: (name: string) => string; workflowToolName: (name: string) => boolean;
  }>('tool-names.js');
  const custom = 'oep_custom_' + '0'.repeat(32) + '_';
  assert.equal(ownToolKey('oep_file_write'), 'file_write');
  assert.equal(ownToolKey('oep_workbook_write'), 'workbook_write');
  for (const spoof of [custom + 'oep_file_write', 'ext_mcp_oep_outlook_send', 'synthetic-mcp_oep_file_write', custom + 'file_write', 'file_write']) {
    assert.equal(ownToolKey(spoof), '', spoof);
  }
  assert.equal(workflowToolName('oep_workflow_run'), true);
  assert.equal(workflowToolName('oep_workflow_preview'), true);
  for (const spoof of [custom + 'oep_workflow_run', 'ext_oep_workflow_run', 'oep_workflow_runner']) assert.equal(workflowToolName(spoof), false, spoof);
  assert.equal(plainToolName('ext_mcp_oep_outlook_send'), 'outlook send');
  assert.equal(plainToolName('synthetic_search'), 'synthetic search');
});
