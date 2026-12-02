import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { helperChat } from '../fixtures/external-helpers/chat.ts';

const helper = await helperChat('codex_cli');
try {
  const count = Number(process.argv[2] ?? 400);
  const delays = (process.argv[3] ?? '0,0,0,2000,2000,2000').split(',').map(Number);
  for (let index = 0; index < count; index++) {
    const folder = join(helper.project, `folder-${Math.floor(index / 20)}`);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, `file-${index}.txt`), Buffer.alloc(Math.floor(20 * 1024 ** 2 / count), 0x61));
  }
  const nativeTimes = new Map();
  for (const delay of new Set(delays)) {
    const samples: number[] = [];
    for (let index = 0; index < 3; index++) {
      const started = performance.now();
      const result = await helper.native(delay);
      assert.equal(result.exit, 0);
      samples.push(Math.round(performance.now() - started));
    }
    nativeTimes.set(delay, samples.sort((a, b) => a - b)[1]);
  }
  for (const intrinsicMs of delays) {
    const started = performance.now();
    const { complete } = await helper.submit(String(intrinsicMs), helper.session, new AbortController().signal);
    const accepted = performance.now();
    const run = await complete;
    const totalMs = Math.round(performance.now() - started);
    const nativeMs = nativeTimes.get(intrinsicMs);
    console.log(JSON.stringify({ files: count, intrinsicMs, nativeMs, acceptMs: Math.round(accepted - started), totalMs,
      overheadMs: totalMs - nativeMs, state: run.state, issue: run.external?.issue, timings: run.external?.timings }));
    if (helper.legacy && run.state === 'failed') assert.equal(run.external?.issue?.code, 'external-output-limit');
    else assert.equal(run.state, 'verified');
  }
} finally { await helper.close(); }
