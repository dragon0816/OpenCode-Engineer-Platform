// S0 spike (docs/design/KNOWLEDGE_PIPELINE_APP.md §9): time a minimal Python tool job under the existing plugin
// runtime (scripts/windows/plugin-job.py: AppContainer + Job, stagePython). Throwaway code, synthetic data only.
//
//   node spike/kb-pipeline-s0/tool-job.ts <root> <runs> [--files N --bytes B] [--index] [--json]
//
// <root> is a temporary OEP data folder (never the real one). Each run calls runPythonJob once and records:
//   ready  - the worker's sandbox is up (bootstrap probe passed), measured from the call
//   rpc    - the worker's first RPC (progress.emit) reaches the host, measured from the call
//   total  - runPythonJob resolved: worker answered, AppContainer profile removed, scratch folder deleted
import { performance } from 'node:perf_hooks';
import { readFileSync } from 'node:fs';
import { runPythonJob } from '../../apps/adapter/src/plugins/python.ts';

const args = process.argv.slice(2);
const root = args[0];
const runs = Number(args[1] ?? 1);
const option = (name: string) => { const i = args.indexOf(name); return i === -1 ? undefined : Number(args[i + 1]); };
const files = option('--files') ?? 0;
const bytes = option('--bytes') ?? 0;
const withIndex = args.includes('--index');
if (!root || !/[\\/]Temp[\\/]|scratchpad/i.test(root)) throw new Error('root must be a temporary folder');

const worker = String.raw`
import os, sqlite3, time
from pathlib import Path
import oep_app

def run(job):
    oep_app.call("progress.emit", percent=1)
    runtime = Path(__file__).resolve().parent.parent
    found = 0
    size = 0
    inbox = runtime / "workspace" / "input"
    if inbox.is_dir():
        for path in inbox.rglob("*"):
            if path.is_file():
                found += 1
                size += path.stat().st_size
    query = None
    index = inbox / "index.sqlite"
    if index.is_file():
      try:  # the runtime path has a long-path prefix (bootstrap.runtime_path); SQLite URIs need a plain path
        start = time.perf_counter()
        plain = str(index).replace(chr(92), "/")
        plain = plain[4:] if plain.startswith("//?/") else plain
        db = sqlite3.connect(f"file:/{plain}?mode=ro&immutable=1", uri=True)
        rows = db.execute(
            "SELECT c.id, c.title, c.summary FROM cards c JOIN card_tags ct ON ct.card_id = c.id "
            "JOIN tags t ON t.id = ct.tag_id WHERE t.name = ? AND t.value = ? ORDER BY c.id LIMIT 50",
            ("product", "X17")).fetchall()
        db.close()
        query = {"rows": len(rows), "ms": round((time.perf_counter() - start) * 1000, 2)}
      except Exception as error:
        query = {"error": repr(error)}
    return {"files": found, "bytes": size, "query": query}
`;

const payload = new Map<string, Uint8Array>([['payload/s0.py', Buffer.from(worker)]]);

function workspace() {
  if (!files && !withIndex) return undefined;
  const map = new Map<string, Uint8Array>();
  const each = files ? Math.floor(bytes / files) : 0;
  for (let i = 0; i < files; i++) map.set(`picks/h1/file-${String(i).padStart(5, '0')}.bin`, Buffer.alloc(each, i % 251));
  if (withIndex) map.set('index.sqlite', readFileSync(process.env.S0_INDEX!));
  return map;
}

const results = [];
for (let run = 0; run < runs; run++) {
  const space = workspace();
  const t0 = performance.now();
  let ready = 0;
  let rpc = 0;
  const output = await runPythonJob(root, payload, { entry: 's0.py', timeoutMs: 60_000, dependencies: [] }, {},
    AbortSignal.timeout(120_000), () => { ready ||= performance.now() - t0; },
    async () => { rpc ||= performance.now() - t0; return null; }, undefined, undefined, space);
  const result = performance.now() - t0;
  results.push({ ready: Math.round(ready), rpc: Math.round(rpc), total: Math.round(result), output });
}
console.log(JSON.stringify(results));
