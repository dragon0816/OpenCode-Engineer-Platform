import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

const toolkit = resolve('workers/python');

function python(directory: string, script: string) {
  return JSON.parse(execFileSync(process.env.OEP_PYTHON || 'python', ['-I', '-B', '-c',
    `import sys, json\nsys.path.insert(0, ${JSON.stringify(toolkit)})\nimport oep_logkit as lk\n${script}`],
  { cwd: directory, encoding: 'utf8', windowsHide: true, timeout: 120_000 }));
}

test('oep_logkit profiles, extracts and aggregates logs and normalizes CSV and JSON results', () => {
  const directory = mkdtempSync(join(process.cwd(), '.phase0/tmp', 'logkit-'));
  try {
    mkdirSync(join(directory, 'input'));
    const log = Array.from({ length: 3000 }, (_, index) =>
      `2026-11-29 08:${String(index % 60).padStart(2, '0')}:00 [${index % 10 ? 'INFO' : 'ERROR'}] case-${index % 3}: ` +
      `${index % 4 ? 'PASS' : 'FAIL'} value=${index % 7}`).join('\r\n') + '\r\n';
    writeFileSync(join(directory, 'input', 'run.log'), '﻿' + log);
    writeFileSync(join(directory, 'input', 'big5.log'), Buffer.from([0xb4, 0xfa, 0xb8, 0xd5, 0x20, 0x50, 0x41, 0x53, 0x53, 0x0a]));
    writeFileSync(join(directory, 'input', 'results.csv'), 'case;result;value\nA;PASS;"1,234.5"\nB;FAIL;12%\n');
    writeFileSync(join(directory, 'input', 'results.json'), JSON.stringify({ meta: { v: 1 }, results: [
      { id: 1, metrics: { rssi: '-71.5' }, tags: ['lte', 'b3'] }, { id: 2, metrics: { rssi: '-70' } }] }));
    writeFileSync(join(directory, 'input', 'results.jsonl'), '{"case":"A","result":"PASS"}\n\n{"case":"B","result":"timeout"}\n');
    const result = python(directory, `
p = lk.profile("input/run.log", sample=2)
rows = lk.extract("input/run.log", "{time} [{level}] {case}: {result} value={value}")
regex = lk.extract("input/run.log", r"\\[(?P<level>ERROR)\\]", limit=5)
summary = lk.pass_fail(rows, "result", by="case")
agg = lk.aggregate(lk.normalize(rows), by=["level"], sum=["value"], max=["value"])
csv_rows = lk.read_csv("input/results.csv")
json_rows = lk.normalize(lk.read_json("input/results.json"))
lines = lk.read_jsonl("input/results.jsonl")
merged = lk.merge(csv_rows, lines, names=["csv", "jsonl"])
written = [lk.write_csv(summary, "summary.csv"), lk.write_json(agg, "tables/agg.json"),
           lk.write_xlsx({"summary": summary, "rows": rows[:50]}, "report.xlsx")]
try:
    lk.write_csv([], "../escape.csv"); escaped = True
except ValueError:
    escaped = False
print(json.dumps({"profile": p, "rows": len(rows), "first": rows[0], "regex": len(regex), "summary": summary, "agg": agg,
                  "csv": csv_rows, "json": json_rows, "jsonl": lines, "merged": merged[-1], "written": written, "escaped": escaped,
                  "grep": len(lk.grep("input/run.log", "FAIL")), "count": lk.count("input/run.log", "ERROR"),
                  "big5": lk.detect_encoding("input/big5.log"), "big5_text": next(lk.lines("input/big5.log"))[1]}))
`);
    assert.equal(result.profile.encoding, 'utf-8-sig');
    assert.equal(result.profile.lines, 3000);
    assert.equal(result.profile.timestamp, 'iso8601');
    assert.deepEqual(result.profile.levels, { INFO: 2700, ERROR: 300 });
    assert.equal(result.profile.head.length, 2);
    assert.equal(result.rows, 3000);
    assert.deepEqual(result.first, { time: '2026-11-29 08:00:00', level: 'ERROR', case: 'case-0', result: 'FAIL', value: '0', line: 1 });
    assert.equal(result.regex, 5);
    assert.deepEqual(result.summary[0], { case: 'case-0', total: 1000, passed: 750, failed: 250, other: 0, pass_rate: 0.75 });
    assert.equal(result.agg.find((row: { level: string }) => row.level === 'ERROR').count, 300);
    assert.equal(result.agg.find((row: { level: string }) => row.level === 'INFO').value_max, 6);
    assert.deepEqual(result.csv, [{ case: 'A', result: 'PASS', value: 1234.5 }, { case: 'B', result: 'FAIL', value: 0.12 }]);
    assert.deepEqual(result.json, [{ id: 1, 'metrics.rssi': -71.5, tags: 'lte; b3' }, { id: 2, 'metrics.rssi': -70 }]);
    assert.deepEqual(result.jsonl, [{ case: 'A', result: 'PASS' }, { case: 'B', result: 'timeout' }]);
    assert.deepEqual(result.merged, { source: 'jsonl', case: 'B', result: 'timeout' });
    assert.deepEqual(result.written, ['output/summary.csv', 'output/tables/agg.json', 'output/report.xlsx']);
    assert.equal(result.escaped, false);
    assert.equal(result.grep, 750);
    assert.equal(result.count, 300);
    assert.equal(result.big5, 'cp950');
    assert.equal(result.big5_text, '測試 PASS');
    const csv = readFileSync(join(directory, 'output', 'summary.csv'), 'utf8');
    assert.match(csv, /^﻿case,total,passed,failed,other,pass_rate\n/);
    assert.equal(readFileSync(join(directory, 'output', 'report.xlsx')).subarray(0, 2).toString(), 'PK');
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
