// S0 spike: where the start time of a worker job goes. Repeats the two staging steps of runPythonJob
// (apps/adapter/src/plugins/python.ts: pythonFiles' interpreter inspection and stagePython's copy of the standard
// library) on their own, and copies N synthetic files of M bytes from disk to disk the way the design's job staging
// (`jobs.start { picks }`, §6.2) would. Throwaway code, synthetic data only, temporary folders only.
//
//   node spike/kb-pipeline-s0/breakdown.ts <tempdir> python   - interpreter inspection + stdlib copy, 5 runs
//   node spike/kb-pipeline-s0/breakdown.ts <tempdir> copy N B - create N files totalling B bytes, then copy them 3 times
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { copyFile, cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { performance } from 'node:perf_hooks';

const [dir, mode, nArg, bArg] = process.argv.slice(2);
if (!dir || !/[\\/]Temp[\\/]|scratchpad/i.test(dir)) throw new Error('dir must be a temporary folder');
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

if (mode === 'python') {
  const inspect = 'import sys, pathlib, json; print(json.dumps({"base": str(pathlib.Path(sys.base_prefix).resolve())}))';
  const out: Record<string, number[]> = { inspect: [], stdlib: [] };
  for (let i = 0; i < 5; i++) {
    let t = performance.now();
    const { base } = JSON.parse(execFileSync(process.env.OEP_PYTHON || 'python.exe', ['-I', '-B', '-c', inspect], { encoding: 'utf8' }));
    out.inspect.push(performance.now() - t);
    const stage = join(dir, `stage-${i}`);
    await mkdir(stage, { recursive: true });
    t = performance.now();
    const filter = (path: string) =>
      !['site-packages', '__pycache__', 'test', 'tests', 'ensurepip', 'idlelib', 'tkinter'].includes(basename(path).toLowerCase());
    const libraries = readdirSync(base, { withFileTypes: true }).filter((f) =>
      f.isFile() && /^(?:python\.exe|[\w.-]+\.(?:dll|pyd)|python312\.zip)$/i.test(f.name));
    await Promise.all(libraries.map(({ name }) => copyFile(join(base, name), join(stage, name))));
    for (const name of ['DLLs', 'Lib']) if (existsSync(join(base, name))) await cp(join(base, name), join(stage, name), { recursive: true, filter });
    out.stdlib.push(performance.now() - t);
    const count = readdirSync(stage, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).length;
    if (i === 0) console.log(JSON.stringify({ stagedFiles: count }));
    await rm(stage, { recursive: true, force: true });
  }
  console.log(JSON.stringify({ inspectMs: out.inspect.map(Math.round), stdlibMs: out.stdlib.map(Math.round),
    medianInspect: Math.round(median(out.inspect)), medianStdlib: Math.round(median(out.stdlib)) }));
} else if (mode === 'copy') {
  const n = Number(nArg);
  const total = Number(bArg);
  const source = join(dir, `src-${n}-${total}`);
  await mkdir(source, { recursive: true });
  const each = Math.floor(total / n);
  const block = Buffer.alloc(each, 7);
  for (let i = 0; i < n; i++) await writeFile(join(source, `f${String(i).padStart(5, '0')}.bin`), block);
  const times: number[] = [];
  for (let i = 0; i < 3; i++) {
    const target = join(dir, `job-${i}`, 'in', 'picks', 'h1');
    await mkdir(join(target, '..'), { recursive: true });
    const t = performance.now();
    await cp(source, target, { recursive: true });
    times.push(performance.now() - t);
    await rm(join(dir, `job-${i}`), { recursive: true, force: true });
  }
  await rm(source, { recursive: true, force: true });
  const ms = median(times);
  console.log(JSON.stringify({ files: n, mb: +(total / 2 ** 20).toFixed(1), copyMs: times.map(Math.round), medianMs: Math.round(ms),
    mbPerSec: Math.round(total / 2 ** 20 / (ms / 1000)), filesPerSec: Math.round(n / (ms / 1000)) }));
}
