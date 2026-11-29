// Live AppContainer tests for builder sandbox Python (design OEP_AGENT_CAPABILITY_BUILDER A.4 and A.12 B0).
// Provisions the pinned data pack from the hash-verified wheel cache unless OEP_PYTHON_DATA_PACK is set.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { zipSync } from 'fflate';
import { HttpError } from '../../apps/adapter/src/http/errors.ts';
import { runPythonJob } from '../../apps/adapter/src/plugins/python.ts';
import { PythonEnvironments } from '../../apps/adapter/src/runs/python-env.ts';
import { PythonSandbox } from '../../apps/adapter/src/runs/python-sandbox.ts';
import { dataDirectory } from './test-data.ts';

const root = mkdtempSync(join(dataDirectory(), 'builder-sandbox-'));
const pack = process.env.OEP_PYTHON_DATA_PACK || join(root, 'python-data');
if (!existsSync(join(pack, 'oep-data-pack.json'))) {
  execFileSync(process.execPath, ['scripts/release/python-data.mjs', pack], { stdio: 'inherit', timeout: 600_000 });
}
const environments = new PythonEnvironments(root, pack);
const sandbox = new PythonSandbox(root, environments);
const project = environments.ensure('main', 'default').id;
const run = (code: string, inputs = new Map<string, Uint8Array>(), env = project) =>
  sandbox.run(env, code, inputs, AbortSignal.timeout(300_000), () => {});
const code = async (operation: Promise<unknown>) => {
  try { await operation; }
  catch (error) { assert.ok(error instanceof HttpError, String(error)); return error.detail.code; }
  assert.fail('Expected the sandbox run to fail');
};

test('sandbox Python has no network, even to a loopback listener', { timeout: 120_000 }, async () => {
  const server = createServer(socket => socket.end('reachable'));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const result = await run(`import socket
for host in (("127.0.0.1", ${port}), ("192.0.2.1", 80), ("1.1.1.1", 443)):
    try:
        socket.create_connection(host, timeout=3)
        print("CONNECTED", host)
    except OSError as error:
        print("BLOCKED", type(error).__name__)
try:
    socket.getaddrinfo("example.com", 443)
    print("DNS")
except OSError:
    print("NO-DNS")`);
    assert.equal(result.status, 'succeeded', result.error);
    assert.doesNotMatch(result.output, /CONNECTED|^DNS$/m);
    assert.equal(result.output.match(/BLOCKED/g)?.length, 3);
  } finally { server.close(); }
});

test('memory, CPU time, wall time and output limits are enforced', { timeout: 300_000 }, async () => {
  sandbox.saveLimits({ memoryMiB: 256, timeoutSeconds: 20, outputFiles: 2, outputMiB: 1 });
  try {
    const memory = await run('block = bytearray(700 * 1024 * 1024)\nprint(len(block))');
    assert.equal(memory.status, 'failed');
    assert.match(memory.error ?? '', /MemoryError/);
    const started = performance.now();
    assert.equal(await code(run('while True:\n    pass')), 'python-timeout');
    assert.ok(performance.now() - started < 60_000);
    assert.equal(await code(run('import oep_logkit as lk\nfor index in range(3):\n    lk.write_text("x", f"file{index}.txt")')), 'python-output-limit');
    assert.equal(await code(run('import oep_logkit as lk\nlk.write_text("x" * (2 * 1024 * 1024), "big.txt")')), 'python-output-limit');
  } finally { sandbox.saveLimits({}); }
  // The Job's own CPU time cap ends a busy worker long before its wall-clock budget.
  const busy = performance.now();
  await assert.rejects(runPythonJob(root, new Map([['payload/sandbox_runner.py', readFileSync('workers/python/sandbox_runner.py')]]),
    { entry: 'sandbox_runner.py', timeoutMs: 120_000, dependencies: [] }, { code: 'while True:\n    pass' }, AbortSignal.timeout(150_000),
    () => {}, async () => null, undefined, undefined, new Map(), undefined, { limits: { memoryBytes: 256 * 1024 * 1024, cpuMs: 1500, cpuRate: 100 } }));
  assert.ok(performance.now() - busy < 60_000);
});

test('one process only: the sandbox cannot start child processes', { timeout: 120_000 }, async () => {
  const result = await run(`import subprocess
try:
    subprocess.run(["cmd.exe", "/c", "echo", "child"], check=True, capture_output=True)
    print("CHILD-STARTED")
except OSError as error:
    print("NO-CHILD", type(error).__name__)`);
  assert.equal(result.status, 'succeeded', result.error);
  assert.match(result.output, /NO-CHILD/);
});

test('owner-imported packages are visible only in their own project environment', { timeout: 180_000 }, async () => {
  const text = (value: string) => new TextEncoder().encode(value);
  const wheel = Buffer.from(zipSync({
    'synthetic_probe/__init__.py': text('ANSWER = "only-in-project-a"\n'),
    'synthetic_probe-0.1.0.dist-info/METADATA': text('Metadata-Version: 2.4\nName: synthetic-probe\nVersion: 0.1.0\nLicense-Expression: MIT\n'),
    'synthetic_probe-0.1.0.dist-info/WHEEL': text('Wheel-Version: 1.0\n'),
    'synthetic_probe-0.1.0.dist-info/RECORD': text(''),
  }));
  const a = environments.ensure('main', 'project-a').id;
  const b = environments.ensure('main', 'project-b').id;
  environments.importWheel(a, 'synthetic_probe-0.1.0-py3-none-any.whl', wheel, createHash('sha256').update(wheel).digest('hex'));
  const probe = 'try:\n    import synthetic_probe\n    print(synthetic_probe.ANSWER)\nexcept ImportError:\n    print("missing")';
  assert.equal((await run(probe, new Map(), a)).output.trim(), 'only-in-project-a');
  assert.equal((await run(probe, new Map(), b)).output.trim(), 'missing');
});

test('the bundled data pack runs pandas, and the log toolkit handles a 50 MB log plus CSV and JSON', { timeout: 300_000 }, async () => {
  const lines: string[] = [];
  let size = 0;
  for (let index = 0; size < 50 * 1024 * 1024; index++) {
    const line = `2026-11-29 08:${String(index % 60).padStart(2, '0')}:${String(index % 60).padStart(2, '0')}.${index % 1000} ` +
      `[${index % 13 ? 'INFO' : 'ERROR'}] case-${index % 40}: ${index % 9 ? 'PASS' : 'FAIL'} rssi=-${60 + index % 30}.5 band=b${index % 8}`;
    lines.push(line);
    size += line.length + 1;
  }
  const log = Buffer.from(lines.join('\n') + '\n');
  const expectedFail = lines.filter(line => / FAIL /.test(line)).length;
  const inputs = new Map<string, Uint8Array>([
    ['logs/run.log', log],
    ['results.csv', Buffer.from('case,result,rssi\ncase-1,PASS,-70.5\ncase-2,FAIL,-80\n')],
    ['results.json', Buffer.from(JSON.stringify({ results: [{ case: 'case-1', m: { snr: '12.5' } }, { case: 'case-2', m: { snr: '9' } }] }))],
  ]);
  const result = await run(`import json, pandas as pd, oep_logkit as lk
info = lk.profile("input/logs/run.log")
rows = lk.iter_extract("input/logs/run.log", "{time} [{level}] {case}: {result} rssi={rssi} band={band}", line_numbers=False)
summary = lk.pass_fail(rows, "result", by="case")
frame = pd.DataFrame(summary)
totals = {"lines": info["lines"], "failed": int(frame["failed"].sum()), "passed": int(frame["passed"].sum())}
table = lk.merge(lk.read_csv("input/results.csv"), lk.normalize(lk.read_json("input/results.json")), names=["csv", "json"])
lk.write_xlsx({"summary": summary, "merged": table}, "report.xlsx")
lk.write_csv(summary, "summary.csv")
lk.write_json(totals, "totals.json")
print(json.dumps({**totals, "encoding": info["encoding"], "pandas": pd.__version__, "merged": len(table)}))`, inputs);
  assert.equal(result.status, 'succeeded', result.error);
  assert.equal(result.dataPack, true);
  const report = JSON.parse(result.output);
  assert.equal(report.lines, lines.length);
  assert.equal(report.failed, expectedFail);
  assert.equal(report.passed, lines.length - expectedFail);
  assert.equal(report.pandas, '3.1.1');
  assert.equal(report.merged, 4);
  assert.deepEqual(result.files.map(file => file.path).sort(), ['report.xlsx', 'summary.csv', 'totals.json']);
  const totals = JSON.parse(sandbox.readOutput(project, result.run, 'totals.json').toString('utf8'));
  assert.deepEqual(totals, { lines: lines.length, failed: expectedFail, passed: lines.length - expectedFail });
  assert.equal(sandbox.readOutput(project, result.run, 'report.xlsx').subarray(0, 2).toString(), 'PK');
  assert.throws(() => sandbox.readOutput(project, result.run, '../env.json'), HttpError);
});

test('sandbox Python reads text lines with positions through the documents.ocr host call', { timeout: 120_000 }, async () => {
  // A synthetic PNG signature is enough here: the host-side OCR is replaced, and the real engine is covered by test:bi-ocr.
  const image = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from('synthetic image body')]);
  const calls: Record<string, unknown>[] = [];
  const ocr = async (params: Record<string, unknown>) => {
    calls.push(params);
    return { status: 'local' as const, text: 'Respondent: Alice Example', lines: [{ text: 'Respondent: Alice Example', box: [12, 40, 220, 18] as [number, number, number, number] }],
      width: 400, height: 300, ocr: { provenance: 'OCR' as const, engine: 'Windows.Media.Ocr (en-US)' } };
  };
  const script = `import json
from oep_ocr import recognize
page = recognize(open("input/form.png", "rb").read())
print(json.dumps({"lines": page["lines"], "engine": page["engine"], "size": [page["width"], page["height"]]}))
try:
    recognize(b"not an image")
except ValueError as error:
    print("REFUSED", error)`;
  const result = await sandbox.run(project, script, new Map([['form.png', image]]), AbortSignal.timeout(120_000), () => {}, undefined, ocr);
  assert.equal(result.status, 'succeeded', result.error);
  const [first, refused] = result.output.trim().split('\n');
  assert.deepEqual(JSON.parse(first), { lines: [{ text: 'Respondent: Alice Example', box: [12, 40, 220, 18] }],
    engine: 'Windows.Media.Ocr (en-US)', size: [400, 300] });
  assert.match(refused, /^REFUSED oep_ocr reads PNG or JPEG images$/);
  assert.deepEqual(calls.map(({ page, mime, base64 }) => ({ page, mime, base64 })), [{ page: 1, mime: 'image/png', base64: image.toString('base64') }]);
  // Without OCR for the turn, the sandbox still has no host calls.
  const none = await run(String.raw`from oep_ocr import recognize
recognize(b"\x89PNG\r\n\x1a\nbody")`, new Map());
  assert.equal(none.status, 'failed');
  assert.match(none.error ?? '', /BrokerError: operation-failed/);
});
