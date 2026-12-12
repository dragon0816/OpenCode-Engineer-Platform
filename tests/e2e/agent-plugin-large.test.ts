// End-to-end test for the field request of 2026-12-10 (DECISIONS): an MCP server shared as one plugin ZIP with about
// 130 MB of data files it reads at run time. The plugin is generated at run time (nothing large is committed): a tiny
// stdio MCP server started through `.mcp.json` with ${CLAUDE_PLUGIN_ROOT}, a plain and a sensitive setting, and
// incompressible synthetic data. It is zipped with Windows' own tar.exe, uploaded as a stream, installed for a Gateway
// agent, and a turn calls its tool, which reads every data file. The test measures the install time, the adapter
// process's memory and the start-up check, refuses an archive over 512 MiB, disables the plugin when its server script
// changes, exports it (byte-reproducible, no setting values) and installs the export on a second OEP data folder through
// 能力 → 外掛 in Chromium, where the settings are asked for again. OEP_CAPTURE_AGENT_PLUGIN_EXPORT=1 saves screenshots
// to docs/validation/agent-plugin-export/.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { chmodSync, closeSync, createWriteStream, ftruncateSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync,
  rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { customMcpName } from '../../apps/adapter/src/runs/custom-mcp.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';
import { type Runtime, startRuntime } from '../../apps/launcher/src/runtime.ts';
import { sse, until } from '../../scripts/phase0/probe-http.ts';
import { chromium } from './chromium.ts';
import { completion, toolCall, type WireRequest } from './synthetic-completion.ts';
import { dataDirectory } from './test-data.ts';
import { waitForFixtureBroker } from './web-api.ts';

type Json = Record<string, any>;
const mebibyte = 1024 * 1024;
const alias = 'synthetic-large-plugin';
const capture = process.env.OEP_CAPTURE_AGENT_PLUGIN_EXPORT === '1';
const shots = join('docs', 'validation', 'agent-plugin-export');
const fingerprint = (path: string) => ({ sha256: createHash('sha256').update(readFileSync(path)).digest('hex'), signer: null, thumbprint: null,
  signatureStatus: 'NotSigned' });
const secrets = new Map<string, string>();
const credentials = {
  readCredentials: (names: string[]) => Object.fromEntries(names.map(name => [name, secrets.get(name)])),
  writeCredential: (name: string, value: string | null) => { if (value === null) secrets.delete(name); else secrets.set(name, value); },
};

const server = `// Synthetic stdio MCP server: "scan" reads every data file of its plugin, found next to this script.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const data = join(dirname(fileURLToPath(import.meta.url)), '..', 'data');
const write = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
function scan() {
  const hash = createHash('sha256');
  let bytes = 0;
  const names = readdirSync(data).sort();
  for (const name of names) {
    const content = readFileSync(join(data, name));
    hash.update(content);
    bytes += content.length;
  }
  return 'SCANNED files=' + names.length + ' bytes=' + bytes + ' sha256=' + hash.digest('hex') + ' label=' + process.env.LOOKUP_LABEL +
    ' token=' + (process.env.LOOKUP_TOKEN ? 'present' : 'missing');
}
createInterface({ input: process.stdin }).on('line', (line) => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (message.id === undefined) return;
  if (message.method === 'initialize') {
    write({ id: message.id, result: { protocolVersion: message.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} },
      serverInfo: { name: 'synthetic-lookup', version: '1.0.0' } } });
  } else if (message.method === 'tools/list') {
    write({ id: message.id, result: { tools: [{ name: 'scan', description: 'Reads every data file of the plugin.',
      inputSchema: { type: 'object', properties: {} } }] } });
  } else if (message.method === 'tools/call') {
    write({ id: message.id, result: { content: [{ type: 'text', text: scan() }] } });
  } else write({ id: message.id, error: { code: -32601, message: 'Method not found' } });
});
`;

/** The plugin of the field request: 130 MiB of incompressible data in 55 files of 2 MiB and one of 20 MiB (all above the 1 MiB
 * line, so start-up leaves them to the background check). */
function buildPlugin(folder: string) {
  mkdirSync(join(folder, '.claude-plugin'), { recursive: true });
  mkdirSync(join(folder, 'bin'), { recursive: true });
  mkdirSync(join(folder, 'data'), { recursive: true });
  mkdirSync(join(folder, 'skills', 'lookup'), { recursive: true });
  writeFileSync(join(folder, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'big-lookup', displayName: 'Synthetic Lookup', version: '2.0.0',
    description: 'Synthetic MCP server with its data files.', userConfig: {
      label: { type: 'string', title: 'Label', description: 'A synthetic plain setting' },
      token: { type: 'string', title: 'Token', description: 'A synthetic sensitive setting', sensitive: true } } }, null, 2));
  writeFileSync(join(folder, '.mcp.json'), JSON.stringify({ lookup: { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/bin/lookup.mjs'],
    env: { LOOKUP_LABEL: '${user_config.label}', LOOKUP_TOKEN: '${user_config.token}' } } }, null, 2));
  writeFileSync(join(folder, 'bin', 'lookup.mjs'), server);
  writeFileSync(join(folder, 'skills', 'lookup', 'SKILL.md'), '---\ndescription: Look things up in the synthetic table.\n---\nCall the scan tool.\n');
  const hash = createHash('sha256');
  let bytes = 0;
  const parts = [...Array.from({ length: 55 }, (_, index) => [`part-${String(index).padStart(3, '0')}.bin`, 2 * mebibyte] as const),
    ['table-large.bin', 20 * mebibyte] as const].sort(([a], [b]) => a < b ? -1 : 1);
  for (const [name, size] of parts) {
    const content = randomBytes(size);
    hash.update(content);
    bytes += size;
    writeFileSync(join(folder, 'data', name), content);
  }
  return { files: parts.length, bytes, sha256: hash.digest('hex') };
}

/** A paired owner session with streaming upload and download. */
async function session(pairURL: string) {
  const launch = new URL(pairURL);
  const origin = launch.origin;
  const paired = await fetch(origin + '/api/pair', { method: 'POST', headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ ticket: new URLSearchParams(launch.hash.slice(1)).get('pair') }) });
  assert.equal(paired.status, 200);
  const cookie = paired.headers.get('set-cookie')!.split(';')[0];
  const { csrf } = await paired.json() as { csrf: string };
  const headers = { cookie, origin, 'x-oep-csrf': csrf };
  const json = async (response: Response, status = 200) => {
    const body = await response.json() as Json;
    assert.equal(response.status, status, JSON.stringify(body));
    return body;
  };
  return {
    origin, cookie,
    get: async (path: string, status = 200) => json(await fetch(origin + path, { headers }), status),
    post: async (path: string, data: object, status = 200) => json(await fetch(origin + path, { method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(data) }), status),
    raw: (path: string, data: object, signal?: AbortSignal) => fetch(origin + path, { method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(data), signal }),
    /**
     * Streams a file as the request body from curl.exe, a separate process, so this process's memory is the adapter's
     * alone. `length` above the file's size sends only the headers (the adapter refuses from the declared length).
     */
    upload: async (path: string, file: string, name: string, length?: number) => {
      const args = ['-s', '-o', '-', '-w', '\n%{http_code}', '-X', 'POST', '-H', `cookie: ${cookie}`, '-H', `origin: ${origin}`, '-H', `x-oep-csrf: ${csrf}`,
        '-H', 'content-type: application/octet-stream', '-H', `x-oep-filename: ${encodeURIComponent(name)}`, '-H', 'expect:'];
      if (length === undefined) args.push('-T', file);
      else args.push('-H', `content-length: ${length}`, '--max-time', '20');
      const { stdout } = await execAsync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'curl.exe'), [...args, origin + path],
        { maxBuffer: 16 * mebibyte }).catch((error: { stdout?: string }) => ({ stdout: error.stdout ?? '' }));
      const cut = stdout.lastIndexOf('\n');
      return { status: Number(stdout.slice(cut + 1)), body: JSON.parse(stdout.slice(0, cut)) as Json };
    },
    /** Saves a download to a file and returns its SHA-256. */
    download: async (path: string, file: string) => {
      const response = await fetch(origin + path, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: '{}' });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('content-type'), 'application/zip');
      await pipeline(Readable.fromWeb(response.body as never), createWriteStream(file));
      return { sha256: createHash('sha256').update(readFileSync(file)).digest('hex'),
        name: decodeURIComponent(/filename\*=UTF-8''(.+)$/.exec(response.headers.get('content-disposition') ?? '')![1]) };
    },
  };
}

// A forced collection separates memory the adapter keeps from buffers it has finished with and V8 has not yet collected.
// V8 frees the memory of dead ArrayBuffers on a background thread after a collection, so `arrayBuffers` read right after
// one gc() can still count every 1 MiB buffer the install dropped (87 MiB when no collection ran during the install).
// The next collection first waits for that sweep, so the second gc() makes the reading exact; live buffers survive both.
setFlagsFromString('--expose-gc');
const collect = runInNewContext('gc') as () => void;
const kept = () => {
  collect();
  collect();
  const { heapUsed, arrayBuffers } = process.memoryUsage();
  return heapUsed + arrayBuffers;
};

/** Samples the process's resident memory (working set) every 10 ms until stopped. */
function memoryProbe() {
  const keptBefore = kept();
  const before = process.memoryUsage.rss();
  let peak = before;
  const timer = setInterval(() => { peak = Math.max(peak, process.memoryUsage.rss()); }, 10);
  return { stop: () => {
    clearInterval(timer);
    peak = Math.max(peak, process.memoryUsage.rss());
    const after = process.memoryUsage.rss();
    return { before, peak, after, keptGrowth: kept() - keptBefore };
  } };
}

const execAsync = promisify(execFile);

/**
 * Ends the browser processes still using a test's Chromium profile. Edge leaves its crashpad handler, GPU and utility
 * processes running after the browser closes; they keep files of the profile open, so removing the test folder failed
 * with EPERM. Only processes whose command line names this profile folder are matched.
 */
async function endBrowserProcesses(profile: string) {
  // Windows paths are case-insensitive, so the profile folder is matched ignoring case; an empty name matches nothing.
  const script = '$dir = $env:OEP_TEST_BROWSER_PROFILE; if (!$dir) { exit 0 }; $deadline = (Get-Date).AddSeconds(15); ' +
    'do { $ids = @(Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -and ' +
    '$_.CommandLine.IndexOf($dir, [System.StringComparison]::OrdinalIgnoreCase) -ge 0 } | ForEach-Object { $_.ProcessId }); ' +
    'if ($ids.Count) { Stop-Process -Id $ids -Force -ErrorAction SilentlyContinue; Wait-Process -Id $ids -Timeout 5 -ErrorAction SilentlyContinue } ' +
    '} while ($ids.Count -and (Get-Date) -lt $deadline); exit 0';
  await execAsync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', script], { env: { ...process.env, OEP_TEST_BROWSER_PROFILE: profile }, windowsHide: true });
}

const toMiB = (bytes: number) => Math.round(bytes / mebibyte);

test('a 130 MB MCP plugin installs from one ZIP, its server reads its data on a Gateway agent, and 匯出 installs it on another OEP', { timeout: 900_000 }, async () => {
  const root = mkdtempSync(join(dataDirectory(), 'agent-plugin-large-'));
  const report: Record<string, unknown> = {};
  try {
    const source = join(root, 'source', 'big-lookup');
    const expected = buildPlugin(source);
    const zip = join(root, 'big-lookup.zip');
    // Windows' own tar.exe (bsdtar) writes the ZIP, so the reader is checked against an archive OEP did not make.
    execFileSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'), ['-a', '-c', '-f', zip, '-C', join(root, 'source'), 'big-lookup']);
    report.zipBytes = statSync(zip).size;
    report.dataBytes = expected.bytes;

    const profile = join(root, 'profile');
    mkdirSync(profile);
    let scanned = '';
    let largestRequest = 0;
    let scanTool = '';
    const synthetic: typeof fetch = async (target, init) => {
      if (String(target).endsWith('/models')) return Response.json({ data: [{ id: alias }] });
      const body = String(init?.body);
      largestRequest = Math.max(largestRequest, body.length);
      if (body.includes('Reply with exactly OEP-READY.')) return Response.json({ choices: [{ message: { content: 'OEP-READY' }, finish_reason: 'stop' }] });
      const { model, messages, tools } = JSON.parse(body) as WireRequest;
      const latest = messages.at(-1);
      const user = JSON.stringify(messages.findLast(({ role }) => role === 'user')?.content);
      if (!user.includes('DATA-SCAN')) return completion(model, [{ role: 'assistant', content: 'Synthetic default' }], 'stop');
      if (latest?.role !== 'tool') {
        assert.ok(tools?.some(({ function: fn }) => fn?.name === scanTool), 'The plugin tool is offered');
        return completion(model, toolCall(0, 'call_scan', scanTool, {}), 'tool_calls');
      }
      scanned = JSON.stringify(latest.content);
      return completion(model, [{ role: 'assistant', content: 'Synthetic data verified' }], 'stop');
    };
    const runtime = await startRuntime(root, { url: 'http://example.invalid/v1', alias, key: randomUUID(), fetch: synthetic,
      isolatedJob: true, mcpFingerprint: fingerprint, mcpCredentials: credentials }, profile);
    let exported = '';
    try {
      let app = await startAdapter(root, runtime, () => {}, false, undefined, undefined, undefined, credentials, undefined,
        { agentPluginDailyChecks: false });
      try {
        let api = await session(app.pairURL());
        const { revision } = await api.get('/api/agents');
        const agent = (await api.post('/api/agents', { revision, name: 'Synthetic data agent' }, 201)).agent;

        // Over the limit: refused from the declared length, before any of the body is read.
        const refused = await api.upload('/api/agent-plugins/preview', zip, 'too-large.zip', 512 * mebibyte + 1);
        assert.equal(refused.status, 413);
        assert.equal(refused.body.errorDetail.code, 'agent-plugin-too-large');
        assert.equal(refused.body.errorDetail.params.limit, '512 MiB');

        // Upload, preview and install, measured in this process (the adapter runs in it).
        const memory = memoryProbe();
        const started = performance.now();
        const uploaded = await api.upload('/api/agent-plugins/preview', zip, 'big-lookup.zip');
        assert.equal(uploaded.status, 200, JSON.stringify(uploaded.body));
        const preview = uploaded.body;
        report.previewMs = Math.round(performance.now() - started);
        assert.equal(preview.name, 'big-lookup');
        assert.equal(preview.fileCount, expected.files + 4);
        assert.ok(preview.totalBytes > expected.bytes);
        const installed = await api.post('/api/agent-plugins/install', { token: preview.token, enableFor: [agent.id] });
        report.installMs = Math.round(performance.now() - started);
        const sample = memory.stop();
        report.memoryMiB = { rssBefore: toMiB(sample.before), rssPeak: toMiB(sample.peak), rssAfter: toMiB(sample.after),
          rssPeakGrowth: toMiB(sample.peak - sample.before), keptAfterCollection: toMiB(sample.keptGrowth) };
        assert.deepEqual(installed.plugins[0].enabledOn, [agent.id]);
        // Nothing of the archive or the data stays in the adapter's memory once the install is done. The peak working set
        // includes the 1 MiB read buffers and HTTP chunks V8 has not collected yet; it stays under a fixed ceiling that does
        // not grow with the plugin (the 64 MiB design held the whole archive and every file at once).
        assert.ok(sample.keptGrowth < 32 * mebibyte, JSON.stringify(report.memoryMiB));
        assert.ok(sample.peak - sample.before < 256 * mebibyte, JSON.stringify(report.memoryMiB));
        assert.deepEqual(readdirSync(join(root, 'agent-plugins', '.staging')), []);

        // The settings, then the server reads its data through a path relative to the plugin root.
        await api.post('/api/agent-plugins/big-lookup/settings', { values: { label: 'SYNTHETIC-LABEL-7', token: 'SYNTHETIC-TOKEN-7' } });
        const detail = await api.get('/api/agent-plugins/big-lookup');
        const serverId = detail.components.find(({ kind }: Json) => kind === 'mcp').derivedId as string;
        assert.match(serverId, /^[0-9a-f]{32}$/);
        scanTool = customMcpName(serverId) + '_scan';
        let lastSeen: unknown;
        await until(async () => {
          const found = (await api.get('/api/settings/mcp/custom')).servers.find(({ id }: Json) => id === serverId);
          lastSeen = found;
          return found?.enabled && found.status === 'connected' ? true : undefined;
        }, 180_000).catch((error: Error) => { throw new Error(`${error.message}: ${JSON.stringify(lastSeen)}`); });
        const workspace = agent.workspaces.find(({ isDefault }: Json) => isDefault).id;
        const route = `/api/agents/${agent.id}/workspaces/${workspace}/sessions`;
        const { id: sessionId } = await api.post(route, {}, 201);
        await waitForFixtureBroker(runtime.client, join(runtime.root, 'agents', agent.id, 'model-work', sessionId));
        const sessionRoute = `${route}/${sessionId}`;
        const events = new AbortController();
        try {
          const stream = await fetch(api.origin + sessionRoute + '/events', { headers: { cookie: api.cookie }, signal: events.signal });
          const turnId = randomUUID();
          await api.post(sessionRoute + '/turns', { id: turnId, text: 'DATA-SCAN: read the synthetic table', attachments: [], workbook: false }, 202);
          const deadline = AbortSignal.any([events.signal, AbortSignal.timeout(120_000)]);
          for await (const frame of sse(stream.body!, deadline)) {
            if (JSON.parse(frame).kind !== 'refresh') continue;
            const run = (await api.get(sessionRoute + '/state')).runs.at(-1);
            if (run?.id !== turnId || !['verified', 'failed', 'indeterminate', 'cancelled'].includes(run.state)) continue;
            assert.equal(run.state, 'verified', JSON.stringify(run));
            break;
          }
        } finally { events.abort(); }
        assert.ok(scanned.includes(`SCANNED files=${expected.files} bytes=${expected.bytes} sha256=${expected.sha256}`), scanned);
        assert.ok(scanned.includes('label=SYNTHETIC-LABEL-7 token=present'), scanned);
        // Data files are never put in a prompt: every model request stayed far below the data's size.
        report.largestModelRequestBytes = largestRequest;
        assert.ok(largestRequest < 512 * 1024, String(largestRequest));

        // 匯出, twice: the same bytes, and none of the setting values.
        exported = join(root, 'exported.zip');
        const exportStarted = performance.now();
        const first = await api.download('/api/agent-plugins/big-lookup/export', exported);
        report.exportMs = Math.round(performance.now() - exportStarted);
        assert.equal(first.name, 'big-lookup-2.0.0.zip');
        const second = await api.download('/api/agent-plugins/big-lookup/export', join(root, 'exported-again.zip'));
        assert.equal(second.sha256, first.sha256);
        rmSync(join(root, 'exported-again.zip'));
        report.exportBytes = statSync(exported).size;
        const exportedBytes = readFileSync(exported);
        for (const value of ['SYNTHETIC-LABEL-7', 'SYNTHETIC-TOKEN-7', serverId]) assert.equal(exportedBytes.includes(Buffer.from(value)), false, value);
        assert.deepEqual(readdirSync(join(root, 'agent-plugins', '.staging')), []);
        await app.close();

        // Start-up check: small files and the server script now, large data files in the background.
        const store = new WebStore(join(root, 'web.sqlite'));
        try {
          const registry = store.agentPluginRegistry(root);
          let at = performance.now();
          registry.recover();
          report.startupCheckMs = Math.round(performance.now() - at);
          at = performance.now();
          await registry.backgroundChecks();
          report.backgroundCheckMs = Math.round(performance.now() - at);
          assert.equal(registry.list()[0].state, 'ready');
          const cold = store.agentPluginRegistry(root);
          at = performance.now();
          assert.equal(cold.verify('big-lookup'), true);
          report.fullHashMs = Math.round(performance.now() - at);
          at = performance.now();
          assert.equal(registry.verify('big-lookup'), true);
          report.cachedVerifyMs = Math.round(performance.now() - at);
        } finally { store.close(); }

        // The server script changes in the stored copy: at the next start the plugin is disabled before its server starts.
        const script = join(root, 'agent-plugins', 'big-lookup', '2.0.0', 'bin', 'lookup.mjs');
        chmodSync(script, 0o666);
        writeFileSync(script, readFileSync(script, 'utf8').replace('SCANNED', 'CHANGED'));
        app = await startAdapter(root, runtime, () => {}, false, undefined, undefined, undefined, credentials, undefined,
          { agentPluginDailyChecks: false });
        api = await session(app.pairURL());
        assert.equal((await api.get('/api/agent-plugins')).plugins[0].state, 'integrity-failed');
        const paused = (await api.get('/api/settings/mcp/custom')).servers.find(({ id }: Json) => id === serverId);
        assert.ok(!paused?.enabled, JSON.stringify(paused));
        await app.close();
      } catch (error) {
        await app.close().catch(() => {});
        throw error;
      }
    } finally { await runtime.stop(); }

    // Another OEP (its own data folder) installs the export through 能力 → 外掛 in Chromium.
    const other = join(root, 'other');
    mkdirSync(join(other, 'web'), { recursive: true });
    const lightRuntime = { root: other, version: '2.3.2', alias, aliases: [alias], builtInAliases: [alias], aliasHealth: () => [{ alias, healthy: true }],
      redact: (value: string) => value, endpoint: { request: async () => new Response(null, { status: 503 }) } } as unknown as Runtime;
    const second = await startAdapter(join(other, 'web'), lightRuntime, () => {}, false, undefined, undefined, undefined, credentials, undefined,
      { dataRoot: other, version: '0.8.0', agentPluginDailyChecks: false });
    let page: Awaited<ReturnType<typeof chromium>> | undefined;
    const oversized = join(root, 'oversized.zip');
    try {
      const api = await session(second.pairURL());
      page = await chromium(join(root, 'chromium'));
      await page.command('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });
      await page.command('Page.navigate', { url: second.pairURL() });
      await page.ready('document.querySelector("#open-capabilities")?.disabled === false', 30_000);
      await page.ready('document.querySelector("#connection").textContent === "已連線"');
      await page.evaluate('document.querySelector("#open-capabilities").click()');
      await page.ready('!document.querySelector("#capabilities-view").hidden');
      await page.evaluate('document.querySelector("#capability-agent-plugins").click()');
      await page.ready('!document.querySelector("#capability-agent-plugin-panel").hidden');
      const screenshot = async (name: string) => {
        if (!capture) return;
        mkdirSync(shots, { recursive: true });
        const { data } = await page!.command<{ data: string }>('Page.captureScreenshot', { format: 'png', fromSurface: true });
        writeFileSync(join(shots, name + '.png'), Buffer.from(data, 'base64'));
      };
      const chooseFile = async (file: string) => {
        const { root: document } = await page!.command<{ root: { nodeId: number } }>('DOM.getDocument');
        const { nodeId } = await page!.command<{ nodeId: number }>('DOM.querySelector', { nodeId: document.nodeId, selector: '#agent-plugin-file' });
        await page!.command('DOM.setFileInputFiles', { nodeId, files: [file] });
      };
      const locale = (value: string) => page!.evaluate(`import('/i18n.js').then(({ setLocale }) => setLocale(${JSON.stringify(value)}))`);

      // A ZIP over 512 MiB is refused in the page with the limit named, before anything is uploaded. The file is extended
      // without writing data (NTFS keeps it unwritten) and removed below.
      const handle = openSync(oversized, 'w');
      ftruncateSync(handle, 512 * mebibyte + 1);
      closeSync(handle);
      await page.evaluate('document.querySelector("#agent-plugin-choose-zip").click()');
      await chooseFile(oversized);
      await page.ready('document.querySelector("#agent-plugins-status").textContent.includes("512 MiB")');
      assert.match(await page.evaluate<string>('document.querySelector("#agent-plugins-status").textContent'), /超過外掛 ZIP 檔 512 MiB 的上限/);

      // Upload with progress, then the preview: the size is shown, and 安裝 shows a busy line while it works.
      await page.evaluate('document.querySelector("#agent-plugin-choose-zip").click()');
      await chooseFile(exported);
      await page.ready('document.querySelector("#agent-plugins-status").getAttribute("aria-busy") === "true" && !!document.querySelector("#agent-plugins-status progress")', 20_000);
      await screenshot('zh-TW-large-install-progress');
      await page.ready('document.querySelector("#agent-plugin-dialog").open', 120_000);
      const dialog = await page.evaluate<string>('document.querySelector("#agent-plugin-dialog").innerText');
      assert.ok(dialog.includes('Synthetic Lookup') && dialog.includes(`${expected.files + 4} 個檔案，共 130 MiB`), dialog);
      await page.evaluate('document.querySelector("#agent-plugin-dialog .button-primary").click()');
      // Its settings are empty, so the settings form opens right after the install (owner decision 2026-12-11, Q7).
      await page.ready('document.querySelector("#agent-plugins-status").textContent === "外掛已儲存。" && document.querySelector("#agent-plugin-dialog").open && !!document.querySelector("#agent-plugin-dialog .agent-plugin-settings")', 120_000);
      await page.evaluate('document.querySelector("#agent-plugin-dialog").close()');
      await page.ready('[...document.querySelectorAll(\'[data-agent-plugin="big-lookup"] button\')].some(button => button.textContent === "匯出")');
      await screenshot('zh-TW-export-button');

      // Same digest as on the first OEP, and its settings are empty: the installer asks for them again.
      const installed = await api.get('/api/agent-plugins/big-lookup');
      const [firstStore] = [new WebStore(join(root, 'web.sqlite'))];
      try { assert.equal(installed.digest, firstStore.agentPluginRegistry(root).list()[0].digest); }
      finally { firstStore.close(); }
      assert.deepEqual(installed.settings.map(({ key, ...rest }: Json) => [key, 'configured' in rest ? rest.configured : rest.value]),
        [['label', null], ['token', false]]);

      // English: the card's 匯出 button, then 更新 from the same ZIP with its upload progress.
      await locale('en');
      await page.ready('[...document.querySelectorAll(\'[data-agent-plugin="big-lookup"] button\')].some(button => button.textContent === "Export")');
      await screenshot('en-export-button');
      await page.evaluate(`[...document.querySelectorAll('[data-agent-plugin="big-lookup"] button')].find(button => button.textContent === 'Update').click()`);
      await chooseFile(exported);
      await page.ready('document.querySelector("#agent-plugins-status").getAttribute("aria-busy") === "true" && !!document.querySelector("#agent-plugins-status progress")', 20_000);
      await screenshot('en-large-install-progress');
      await page.ready('document.querySelector("#agent-plugin-dialog").open', 120_000);
      assert.ok((await page.evaluate<string>('document.querySelector("#agent-plugin-dialog").innerText')).includes('Synthetic Lookup'));
      await page.evaluate('document.querySelector("#agent-plugin-dialog .settings-actions button").click()');
      assert.equal(await page.evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
    } finally {
      await page?.close();
      await second.close();
      rmSync(oversized, { force: true });
    }
  } finally {
    console.log('Large plugin measurements:', JSON.stringify(report));
    writeFileSync(join(dataDirectory(), 'agent-plugin-large-report.json'), JSON.stringify(report, null, 2));
    await endBrowserProcesses(join(root, 'chromium'));
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
