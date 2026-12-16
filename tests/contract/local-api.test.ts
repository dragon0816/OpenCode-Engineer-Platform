import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, rmdirSync, symlinkSync, truncateSync, unlinkSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { execFileSync } from 'node:child_process';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { requestedReopen } from '../../apps/launcher/src/browser.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { until } from '../../scripts/phase0/probe-http.ts';
import { benchmarkJson, benchmarkNames } from '../fixtures/benchmark-upload.ts';
import { guardedFixtureDirectory } from '../project-test-directory.ts';

test('local API restricts routing, pairing, mutations, file intake and session ownership', async (t) => {
  mkdirSync('.phase0/tmp', { recursive: true });
  const root = mkdtempSync(join(process.cwd(), '.phase0/tmp', 'local-api-'));
  const secret = randomUUID();
  const runtime = {
    root, version: '2.3.2', alias: 'synthetic-api', gatewayCursor: () => 0, gatewaySince: () => [],
    aliases: ['synthetic-api'],
    builtInAliases: ['synthetic-api'],
    credentialsConfigured: true,
    aliasHealth: () => [{ alias: 'synthetic-api', healthy: true }],
    checkAliases: async () => true,
    setTurnBoundary: () => undefined,
    redact: (value: string) => value.replaceAll(secret, '[redacted]'),
    endpoint: { hidden: secret, request: async () => new Response(null, { status: 503 }) },
    client: {
      session: { create: async (input: { agent: string; location: object; model: object }) => ({ ...input, id: randomUUID() }) },
      message: { list: async () => ({ data: [] }) },
    },
  } as unknown as Runtime;
  let stops = 0;
  // The owner terminal reads project secrets; keep the real Windows Credential Manager out of this test.
  const secrets = new Map<string, string>();
  const projectSecretStore = { read: (target: string) => secrets.get(target), write: (target: string, value: string) => { secrets.set(target, value); },
    remove: (target: string) => { secrets.delete(target); }, list: (prefix: string) => [...secrets.keys()].filter(target => target.startsWith(prefix)) };
  const server = await startAdapter(root, runtime, () => { stops++; }, false, undefined, undefined, undefined, undefined, undefined,
    { projectSecretStore });
  try {
    const url = new URL(server.pairURL());
    const origin = url.origin;
    const ticket = new URLSearchParams(url.hash.slice(1)).get('pair');
    const pair = () => fetch(`${origin}/api/pair`, { method: 'POST', headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ ticket }) });
    const html = await fetch(origin);
    assert.match(await html.text(), /<title data-i18n="ui\.oep-workbench"><\/title>/);
    for (const [locale, title] of [['zh-TW', 'OEP 工程工作台'], ['en', 'OEP Workbench']]) {
      const catalog = await fetch(origin + '/i18n/' + locale + '.js');
      assert.equal(catalog.status, 200);
      assert.match(catalog.headers.get('content-type')!, /^text\/javascript/);
      assert.ok((await catalog.text()).includes(title));
    }
    assert.match(html.headers.get('content-security-policy')!, /frame-ancestors 'none'/);
    for (const path of ['/', '/app.js', '/api.js', '/style.css', '/i18n.js', '/i18n/en.js', '/i18n/zh-TW.js']) {
      assert.ok(!(await (await fetch(origin + path)).text()).includes(secret));
    }
    const wrongHost = await new Promise<number | undefined>((resolve, reject) => {
      httpRequest(origin, { headers: { host: 'example.invalid' } }, (res) => {
        res.resume();
        resolve(res.statusCode);
      }).on('error', reject).end();
    });
    assert.equal(wrongHost, 403);
    const unpaired = await fetch(`${origin}/api/bootstrap`);
    assert.equal(unpaired.status, 401);
    assert.deepEqual(await unpaired.json(), {
      error: '請雙擊 Windows 啟動器開啟 OEP。',
      errorDetail: { code: 'launch-required', text: '請雙擊 Windows 啟動器開啟 OEP。' },
    });
    assert.equal((await fetch(origin, { headers: { origin: 'https://example.invalid' } })).status, 403);
    assert.equal((await fetch(origin, { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
    assert.equal((await fetch(`${origin}/api/pair`, { method: 'OPTIONS' })).status, 405);
    const paired = await pair();
    assert.equal(paired.status, 200);
    assert.equal((await pair()).status, 403);
    await t.test('Windows reopen request writes a private one-time pairing URL', { skip: process.platform !== 'win32' }, async () => {
      const original = { USERPROFILE: process.env.USERPROFILE, TEMP: process.env.TEMP };
      const profile = join(root, 'pair-profile');
      const temp = join(profile, 'temp');
      mkdirSync(temp, { recursive: true });
      process.env.USERPROFILE = profile;
      process.env.TEMP = temp;
      const request = (directory: string) => {
        const id = randomUUID();
        const output = join(directory, `oep-pair-${id}.txt`);
        writeFileSync(join(root, `open-${id}.request`), JSON.stringify({ pairUrlFile: output }));
        return output;
      };
      try {
        // Even when TEMP points there, an output outside USERPROFILE must be rejected before minting.
        process.env.TEMP = root;
        const outside = request(root);
        let minted = 0;
        assert.equal(requestedReopen(root, () => { minted++; return server.pairURL(); }), false);
        assert.equal(minted, 0);
        assert.throws(() => readFileSync(outside), { code: 'ENOENT' });

        process.env.TEMP = temp;
        const output = request(temp);
        assert.equal(requestedReopen(root, server.pairURL), false);
        let text = '';
        for (let attempt = 0; !text && attempt < 120; attempt++) {
          try { text = readFileSync(output, 'utf8'); }
          catch (error) {
            if (!['ENOENT', 'EACCES', 'EBUSY'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
            await delay(100);
          }
        }
        assert.ok(text, 'OEP wrote the pairing file');
        const powershell = join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe');
        execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', `
          $ErrorActionPreference = 'Stop'
          $acl = Get-Acl -LiteralPath $env:PAIR_TEST_FILE
          $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
          $rules = $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
          if (!$acl.AreAccessRulesProtected -or $rules.Count -ne 1 -or $rules[0].IdentityReference -ne $sid -or
              $rules[0].AccessControlType -ne 'Allow') { exit 1 }
        `], { env: { SystemRoot: process.env.SystemRoot, PAIR_TEST_FILE: output } });
        const additional = new URL(text);
        assert.equal(additional.origin, origin);
        const extraTicket = new URLSearchParams(additional.hash.slice(1)).get('pair');
        const pairAdditional = () => fetch(`${origin}/api/pair`, { method: 'POST', headers: { origin, 'content-type': 'application/json' },
          body: JSON.stringify({ ticket: extraTicket }) });
        assert.equal((await pairAdditional()).status, 200);
        assert.equal((await pairAdditional()).status, 403);
      } finally {
        for (const [name, value] of Object.entries(original)) {
          if (value === undefined) delete process.env[name];
          else process.env[name] = value;
        }
      }
    });
    const setCookie = paired.headers.get('set-cookie')!;
    assert.match(setCookie, /HttpOnly; SameSite=Strict/);
    const cookie = setCookie.split(';')[0];
    const { csrf } = await paired.json();
    const headers = { cookie, origin, 'x-oep-csrf': csrf, 'content-type': 'application/json' };
    const post = (path: string, data: object, overrides: Record<string, string> = {}) => fetch(origin + path, {
      method: 'POST', headers: { ...headers, ...overrides }, body: JSON.stringify(data),
    });
    assert.equal((await post('/api/sessions', { agent: 'inspector' }, { origin: '' })).status, 403);
    assert.equal((await post('/api/sessions', { agent: 'inspector' }, { origin: 'null' })).status, 403);
    assert.equal((await post('/api/sessions', { agent: 'inspector' }, { 'x-oep-csrf': 'bad' })).status, 403);
    assert.equal((await post('/api/sessions', { agent: 'inspector' }, { cookie: '' })).status, 401);
    assert.equal((await post('/api/sessions', { agent: 'shell' })).status, 400);
    await t.test('project file previews require owner pairing, a current folder grant and a safe bounded relative path', {
      skip: process.platform !== 'win32',
    }, async (projectTest) => {
      const fixtures = guardedFixtureDirectory('oep-project-files-api-');
      projectTest.after(() => rm(fixtures, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 }));
      const folder = join(fixtures, 'project');
      const sibling = join(fixtures, 'external');
      for (const path of [folder, sibling, join(folder, 'nested'), join(folder, '.git')]) mkdirSync(path);
      const note = 'nested/合成 text.md';
      writeFileSync(join(folder, note), '# Synthetic project notes\n');
      writeFileSync(join(sibling, 'outside.txt'), 'synthetic outside project');
      const limit = 50 * 1024 * 1024;
      writeFileSync(join(folder, 'big.txt'), 'Synthetic oversized file');
      truncateSync(join(folder, 'big.txt'), limit + 1);
      writeFileSync(join(folder, 'binary.dat'), Buffer.from([0, 255]));
      symlinkSync(sibling, join(folder, 'junction'), 'junction');
      linkSync(join(sibling, 'outside.txt'), join(folder, 'linked.txt'));
      const available = await (await fetch(origin + '/api/agents', { headers })).json();
      const created = await post('/api/agents', {
        revision: available.revision, name: 'Synthetic explorer specialist',
        projectFolder: { path: folder, classification: 'confidential', confirm: true },
      });
      assert.equal(created.status, 201);
      const { agent } = await created.json();
      const route = '/api/agents/' + agent.id;
      const endpoint = route + '/project-files';
      const revision = agent.projectFolder.revision;
      const list = { action: 'list', path: '', hideNoise: true, revision };
      const diff = { action: 'diff', path: note, revision };
      const watch = { action: 'watch', path: '', revision };
      const read = (path: string) => post(endpoint, { action: 'read', path, revision });
      assert.equal((await post(endpoint, list, { cookie: '' })).status, 401);
      assert.equal((await post(endpoint, list, { 'x-oep-csrf': '' })).status, 403);
      assert.equal((await post('/api/agents/main/project-files', list)).status, 404);
      assert.equal((await post(endpoint, { ...list, revision: revision + 1 })).status, 409);
      assert.equal((await post(endpoint, watch, { 'x-oep-csrf': '' })).status, 403);
      assert.equal((await post(endpoint, { ...watch, revision: revision + 1 })).status, 409);
      assert.equal((await post(endpoint, { ...diff, path: '../external/outside.txt' })).status, 400);
      assert.deepEqual(await (await post(endpoint, diff)).json(), { kind: 'unavailable' });
      const directory = await post(endpoint, list);
      assert.equal(directory.status, 200);
      assert.equal(directory.headers.get('cache-control'), 'no-store');
      assert.deepEqual((await directory.json()).entries.map(({ name }: { name: string }) => name),
        ['nested', 'big.txt', 'binary.dat', 'linked.txt']);
      const hidden = await post(endpoint, { ...list, hideNoise: false });
      assert.equal(hidden.status, 200);
      assert.equal((await hidden.json()).entries[0].name, '.git');
      assert.deepEqual(await (await read(note)).json(), { kind: 'text', text: '# Synthetic project notes\n' });
      assert.deepEqual(await (await read('big.txt')).json(), { kind: 'large', bytes: limit + 1, limit });
      assert.deepEqual(await (await read('binary.dat')).json(), { kind: 'binary', bytes: 2, mime: 'application/octet-stream' });
      for (const path of ['../external/outside.txt', 'nested/../../external/outside.txt', join(sibling, 'outside.txt'), 'binary.dat:stream']) {
        const rejected = await read(path);
        assert.equal(rejected.status, 400);
        assert.equal((await rejected.json()).errorDetail.code, 'project-view-path');
      }
      for (const path of ['junction/outside.txt', 'linked.txt']) assert.equal((await read(path)).status, 404);
      assert.equal((await post(endpoint, { ...list, path: 'junction' })).status, 404);
      const stream = await fetch(origin + endpoint, { method: 'POST', headers, body: JSON.stringify(watch),
        signal: AbortSignal.timeout(15_000) });
      assert.match(stream.headers.get('content-type') ?? '', /^text\/event-stream/);
      const reader = stream.body!.getReader();
      try {
        assert.match(Buffer.from((await reader.read()).value ?? []).toString(), /^data: /);
        writeFileSync(join(folder, 'watch-created.txt'), 'Synthetic update in a non-repository folder');
        assert.match(Buffer.from((await reader.read()).value ?? []).toString(), /^data: /);
      } finally { await reader.cancel(); }
      using db = new DatabaseSync(join(root, 'web.sqlite'));
      const audit = db.prepare('SELECT section FROM web_settings_audit WHERE section LIKE ? ORDER BY id')
        .all('project-folder-view-%');
      assert.deepEqual(audit.map(({ section }) => section), ['list', 'list', 'read', 'read', 'read']
        .map(action => `project-folder-view-${action}:${agent.id}`));
      const removed = await post(route, { action: 'edit', revision: agent.revision, projectFolder: null });
      assert.equal(removed.status, 200);
      assert.equal((await post(endpoint, list)).status, 409);
    });
    await t.test('owner terminal routes enforce pairing, binding, frame bounds and tab limits', { skip: process.platform !== 'win32' }, async t => {
      const fixtures = guardedFixtureDirectory('oep-terminal-contract-');
      const projects: { id: string; revision: number }[] = [];
      const sessions: { path: string; id: string }[] = [];
      const route = (id: string) => '/api/agents/' + id + '/terminal/';
      const open = { shell: 'powershell', cols: 240, rows: 24 };
      try {
        for (let index = 0; index < 3; index++) {
          const folder = join(fixtures, 'project-' + index);
          mkdirSync(folder);
          const current = await (await fetch(origin + '/api/agents', { headers })).json();
          const response = await post('/api/agents', { revision: current.revision, name: 'Synthetic terminal ' + index,
            projectFolder: { path: folder, classification: 'unclassified', confirm: true } });
          assert.equal(response.status, 201);
          projects.push((await response.json()).agent);
        }
        const [first, second, third] = projects.map(project => route(project.id));
        const unknown = randomUUID();
        for (const action of ['list', 'open', ...['stream', 'input', 'resize', 'close'].map(action => unknown + '/' + action)]) {
          const path = first + action;
          assert.equal((await post(path, {}, { cookie: '' })).status, 401, action);
          assert.equal((await post(path, {}, { 'x-oep-csrf': 'bad' })).status, 403, action);
          assert.equal((await post(path, {}, { origin: 'https://example.invalid' })).status, 403, action);
          assert.equal((await post(route('main') + action, {})).status, 404, action);
        }
        const badShell = await post(first + 'open', { ...open, shell: 'C:\\unreviewed\\example.exe' });
        assert.equal(badShell.status, 409);
        assert.equal((await post(first + 'list?query=1', {})).status, 400);
        for (const path of [first, second]) {
          for (let index = 0; index < 4; index++) {
            const response = await post(path + 'open', open);
            assert.equal(response.status, 201, await response.clone().text());
            sessions.push({ path, id: (await response.json()).id });
          }
          assert.equal((await post(path + 'open', open)).status, 409);
        }
        assert.equal((await post(third + 'open', open)).status, 409);
        const { id, path } = sessions[0];
        assert.equal((await post(path + id + '/input', { text: 'a'.repeat(8193) })).status, 400);
        assert.equal((await post(path + id + '/resize', { cols: 401, rows: 24 })).status, 400);
        assert.equal((await post(second + id + '/close', {})).status, 404);
        const output = await post(path + id + '/stream', { after: 0 });
        assert.equal(output.status, 200);
        assert.match(output.headers.get('content-type')!, /^text\/event-stream/);
        assert.equal(output.headers.get('cache-control'), 'no-store');
        const reader = output.body!.pipeThrough(new TextDecoderStream()).getReader();
        let text = '';
        const read = (async () => {
          for (;;) {
            const chunk = await reader.read();
            if (chunk.done) return;
            text += chunk.value;
          }
        })();
        try {
          await until(async () => text.includes('PS ') || undefined);
          assert.equal((await post(path + id + '/input', { text: "[Console]::WriteLine(('BOUND'+'=') + (Get-Location).Path)\r" })).status, 200);
          const cwd = 'BOUND=' + join(fixtures, 'project-0');
          await until(async () => text.includes(JSON.stringify(cwd).slice(1, -1)) || undefined);
        } finally {
          await reader.cancel();
          await read;
        }
        const fresh = new URL(server.pairURL());
        const other = await post('/api/pair', { ticket: fresh.hash.slice(6) }, { cookie: '' });
        assert.equal(other.status, 200);
        const otherHeaders = { cookie: other.headers.get('set-cookie')!.split(';')[0], 'x-oep-csrf': (await other.json()).csrf };
        assert.deepEqual((await (await post(path + 'list', {}, otherHeaders)).json()).sessions, []);
        assert.equal((await post(path + id + '/stream', { after: 0 }, otherHeaders)).status, 404);
        const detached = await post('/api/agents/' + projects[0].id, { action: 'edit', revision: projects[0].revision, projectFolder: null });
        assert.equal(detached.status, 200);
        assert.equal((await post(first + 'list', {})).status, 404);
        const replacement = await post(third + 'open', open);
        assert.equal(replacement.status, 201);
        sessions.push({ path: third, id: (await replacement.json()).id });
      } finally {
        for (const { path, id } of sessions) await post(path + id + '/close', {});
        // A detached project's folder rules are released in the background, which briefly holds the folder open.
        // The asynchronous retry keeps the adapter in this process running meanwhile.
        t.after(() => rm(fixtures, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 }));
      }
    });
    const bootstrap = await (await fetch(`${origin}/api/bootstrap`, { headers: { cookie } })).json();
    assert.equal(bootstrap.csrf, csrf);
    const helpersPath = '/api/settings/external-helpers';
    assert.equal((await fetch(origin + helpersPath)).status, 401);
    assert.equal((await post(helpersPath + '/recheck', { provider: 'codex_cli' }, { 'x-oep-csrf': 'bad' })).status, 403);
    const helpers = await (await fetch(origin + helpersPath, { headers: { cookie } })).json();
    assert.deepEqual(helpers.map(({ provider }: { provider: string }) => provider), ['codex_cli', 'claude_code', 'cursor_agent', 'gemini_cli', 'antigravity_cli', 'copilot_cli']);
    for (const { provider, enabled, revision, status, ...rest } of helpers) {
      assert.equal(enabled, false);
      // The per-run confirmation and the Claude terms checkbox are gone (DECISIONS 2026-11-30, 1.0.23 gates).
      assert.equal('confirmEachRun' in rest || 'termsConfirmed' in rest, false);
      assert.deepEqual(status, { installation: 'unknown', login: 'unknown' });
      const probe = await post(helpersPath + '/recheck', { provider });
      assert.equal(probe.status, 200);
      assert.deepEqual(await probe.json(), status);
      const blocked = await post(helpersPath, { provider, enabled: true, revision });
      assert.equal(blocked.status, 409);
      assert.equal((await blocked.json()).errorDetail.code, 'external-helper-unavailable');
    }
    assert.equal((await fetch(origin + helpersPath + '/policy')).status, 401);
    // Strict mode is gone (DECISIONS 2026-11-30).
    assert.equal((await fetch(origin + helpersPath + '/policy', { headers: { cookie } })).status, 404);
    assert.equal((await fetch(origin + '/api/settings/model')).status, 401);
    assert.equal((await post('/api/settings/model', { alias: 'synthetic-api' }, { 'x-oep-csrf': 'bad' })).status, 403);
    assert.equal((await post('/api/settings/model', { alias: 'unapproved-alias' })).status, 400);
    const model = await (await fetch(origin + '/api/settings/model', { headers: { cookie } })).json();
    assert.deepEqual(model, { defaultAlias: 'synthetic-api', aliases: [{ alias: 'synthetic-api', healthy: true }], credentialsConfigured: true,
      selected: ['synthetic-api'], configuredDefaultAlias: 'synthetic-api', choices: ['synthetic-api'], discoveredAt: null,
      maxSelected: 8, restartRequired: false, canRestart: false });
    assert.equal((await post('/api/settings/model', { alias: 'synthetic-api', selected: ['synthetic-api', 'unknown-model'] })).status, 400);
    const noteEdit = { notes: { 'synthetic-api': 'Owner alias note' } };
    assert.equal((await post('/api/settings/model', noteEdit, { 'x-oep-csrf': 'bad' })).status, 403);
    for (const notes of [{ 'synthetic-api': 'x'.repeat(161) }, { 'unknown-model': 'Unknown model' }, { 'synthetic-api': null }]) {
      const rejected = await post('/api/settings/model', { notes });
      assert.equal(rejected.status, 400);
      assert.equal((await rejected.json()).errorDetail.code, 'invalid-model-note');
    }
    const savedNote = await post('/api/settings/model', noteEdit);
    assert.equal(savedNote.status, 200);
    assert.deepEqual(await savedNote.json(), { ...model, modelNotes: { 'synthetic-api': { mappedModel: null, note: 'Owner alias note' } } });
    assert.equal((await post('/api/settings/model/test', { alias: 'unknown-model' })).status, 400);
    assert.equal(bootstrap.job.state, 'awaiting_review');
    const first = await (await post('/api/sessions', { agent: 'inspector' })).json();
    const second = await (await post('/api/sessions', { agent: 'workbook' })).json();
    const a = `/api/sessions/${first.id}`;
    const b = `/api/sessions/${second.id}`;
    for (const path of ['/api/info', '/api/event', '/api/anything', `${a}/artifacts/${randomUUID()}`]) {
      assert.equal((await fetch(origin + path, { headers: { cookie } })).status, 404);
    }
    assert.equal((await fetch(`${origin}${a}/events`)).status, 401);
    assert.equal((await fetch(`${origin}${a}/artifacts/${randomUUID()}`)).status, 401);
    assert.equal((await fetch(`${origin}${a}/artifacts/%2e%2e%2fworkbook`, { headers: { cookie } })).status, 400);
    const attachment = (name: string, bytes: BodyInit, type = 'application/octet-stream') =>
      fetch(`${origin}${a}/attachments`, { method: 'POST',
        headers: { ...headers, 'content-type': type, 'x-oep-filename': encodeURIComponent(name) }, body: bytes });
    for (const name of ['../fixture.txt', 'file:///C:/fixture.txt', '\\\\test.invalid\\fixture.txt', 'fixture.txt:stream', 'C:\\fixture.txt']) {
      assert.equal((await attachment(name, 'synthetic text')).status, 400, name);
    }
    assert.equal((await attachment('script.exe', 'text')).status, 415);
    assert.equal((await attachment('invalid.png', 'plain text', 'image/png')).status, 415);
    const oversize = await new Promise<number | undefined>((resolve, reject) => {
      const request = httpRequest(origin + a + '/attachments', { method: 'POST',
        headers: { ...headers, 'content-length': 20 * 1024 * 1024 + 1, 'x-oep-filename': 'large.txt' } }, (res) => {
        res.resume();
        resolve(res.statusCode);
      }).on('error', reject);
      request.flushHeaders();
    });
    assert.equal(oversize, 413);
    assert.equal((await attachment('bad.txt', Buffer.from([255]))).status, 422);
    const original = await attachment('合成資料.txt', 'synthetic text');
    assert.equal(original.status, 201);
    const source = await original.json();
    assert.equal(source.name, '合成資料.txt');
    assert.ok(!('path' in source));
    assert.equal((await post(`${b}/turns`, { id: randomUUID(), text: 'Open attachment', attachments: [source.id], workbook: false })).status, 404);
    for (const bad of ['../fixture.txt', 'file:///C:/fixture.txt', 'data:text/plain,abc', 'https://example.invalid/doc.pdf']) {
      assert.equal((await post(`${a}/turns`, { id: randomUUID(), text: 'Open attachment', attachments: [bad], workbook: false })).status, 400);
    }
    const state = await (await fetch(origin + a + '/state', { headers: { cookie } })).json();
    assert.equal(state.attachments.length, 1);
    assert.equal(state.messages.length, 0);
    assert.ok(!JSON.stringify(state).includes(root));
    const benchmarkUpload = (path: string, name: string, type: string) =>
      fetch(origin + path + '/attachments', { method: 'POST',
        headers: { ...headers, 'content-type': type, 'x-oep-filename': encodeURIComponent(name) }, body: benchmarkJson });
    const expectBenchmark = async (path: string, name: string, type: string) => {
      const response = await benchmarkUpload(path, name, type);
      const result = await response.json();
      assert.equal(response.status, 201, `${name} (${type}): ${result.errorDetail?.code ?? 'upload'}`);
      assert.equal(result.name, name);
      assert.equal(result.mime, 'text/plain');
      assert.equal(result.bytes, Buffer.byteLength(benchmarkJson));
      assert.equal(result.converted, false);
      assert.ok(!('path' in result));
      const preview = await fetch(origin + path + '/attachments/' + result.id + '/preview', { headers: { cookie } });
      assert.equal(preview.status, 200);
      assert.equal(await preview.text(), benchmarkJson);
    };
    for (const name of benchmarkNames) {
      for (const type of ['application/octet-stream', 'application/json']) await expectBenchmark(a, name, type);
    }
    // A file-only snapshot preserves the session row but omits its empty attachment directories.
    const restoredWorkspace = join(root, 'sessions', second.id);
    rmdirSync(join(restoredWorkspace, 'attachments'));
    rmdirSync(restoredWorkspace);
    await expectBenchmark(b, benchmarkNames[0], 'application/octet-stream');

    const { id: blockedSession } = await (await post('/api/sessions', { agent: 'inspector' })).json();
    const scoped = '/api/agents/main/workspaces/legacy-default/sessions/' + blockedSession;
    const blockedFolder = join(root, 'sessions', blockedSession, 'attachments');
    rmdirSync(blockedFolder);
    writeFileSync(blockedFolder, 'synthetic storage blocker');
    for (let attempt = 0; attempt < 4; attempt++) {
      const response = await benchmarkUpload(scoped, benchmarkNames[1], 'application/json');
      assert.equal(response.status, 503);
      assert.equal((await response.json()).errorDetail.code, 'upload-storage-unavailable');
    }
    assert.equal(readFileSync(blockedFolder, 'utf8'), 'synthetic storage blocker');
    unlinkSync(blockedFolder);
    await expectBenchmark(scoped, benchmarkNames[1], 'application/json');

    // Fail source registration after the original is staged and the attachment insert has run.
    const savedFiles = readdirSync(blockedFolder);
    using fault = new DatabaseSync(join(root, 'web.sqlite'));
    fault.exec("CREATE TRIGGER synthetic_upload_fault BEFORE INSERT ON external_sources BEGIN SELECT RAISE(ABORT, 'synthetic private storage detail'); END");
    try {
      const response = await benchmarkUpload(scoped, benchmarkNames[0], 'application/json');
      assert.equal(response.status, 503);
      assert.equal((await response.json()).errorDetail.code, 'unavailable');
      assert.deepEqual(readdirSync(blockedFolder), savedFiles);
      const state = await (await fetch(origin + scoped + '/state', { headers: { cookie } })).json();
      assert.equal(state.attachments.length, 1);
      assert.ok(state.attachments[0].sourceId);
    } finally { fault.exec('DROP TRIGGER synthetic_upload_fault'); }
    await expectBenchmark(scoped, benchmarkNames[0], 'application/json');

    const diagnostics = scoped + '/attachment-diagnostics';
    assert.equal((await post(diagnostics, { code: 'upload-client-file-read' }, { 'x-oep-csrf': 'bad' })).status, 403);
    assert.equal((await post(diagnostics, { code: root })).status, 400);
    assert.equal((await post(diagnostics, { code: 'upload-client-file-read', filename: benchmarkNames[0] })).status, 400);
    assert.equal((await post(diagnostics, { code: 'upload-client-file-read' })).status, 200);
    const auditText = readFileSync(join(root, 'web-uploads.jsonl'), 'utf8');
    // The log names the failure class, the step and the kind of conversation, never a path or a file name.
    assert.equal(auditText.includes(root) || auditText.includes(JSON.stringify(root).slice(1, -1)) ||
      benchmarkNames.some(name => auditText.includes(name)) || auditText.includes('synthetic private storage detail'), false);
    const audit = auditText.trim().split('\n').map((line) => JSON.parse(line));
    assert.deepEqual(audit.map(({ code }) => code),
      [...Array(4).fill('upload-storage-unavailable'), 'upload-unexpected', 'upload-client-file-read']);
    const at = (entry: { at: string }) => new Date(entry.at).toISOString();
    for (const entry of audit.slice(0, 4)) assert.deepEqual(entry, { event: 'attachment-upload-failed', code: 'upload-storage-unavailable',
      issue: 'unsafe-path', stage: 'folder', scope: 'main', at: at(entry) });
    assert.deepEqual(audit[4], { event: 'attachment-upload-failed', code: 'upload-unexpected', issue: 'other', stage: 'record',
      scope: 'main', at: at(audit[4]) });
    assert.deepEqual(audit[5], { event: 'attachment-upload-failed', code: 'upload-client-file-read', at: at(audit[5]) });

    writeFileSync(join(root, 'sessions', first.id, 'attachments', 'staging-00000000-0000-0000-0000-000000000000.tmp'), 'orphan');
    assert.equal((await post('/api/stop', {})).status, 202);
    assert.equal(stops, 1);
    assert.match(readFileSync(join(root, 'web.sqlite')).subarray(0, 16).toString(), /SQLite/);
  } finally { await server.close(); }
});
