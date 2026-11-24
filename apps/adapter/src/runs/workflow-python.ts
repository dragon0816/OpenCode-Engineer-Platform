// Adapted from src/capabilities/coding_change/run_python.py and manifest.py.
// Source: dragon0816/agentic-engineering-platform@861d0c0ca0813073f3944d4aff88818980beff2a
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { atRepo } from '../../../launcher/src/paths.ts';
import { runPythonJob } from '../plugins/python.ts';
import { objectRecord } from '../opencode/tool-transport.ts';
import { fileWriteLimit, validOutputName } from './controlled-files.ts';
import type { LocalReferences } from './local-references.ts';
import type { LocalReference } from './reference-ledger.ts';

export const pythonTarget = 'coding/run-python@1.0.0';

export const pythonWorkflow = {
  metadata: { identity: 'engineering/run-python@1.0.0' },
  kind: 'workflow',
  description: 'Run a Python script in an isolated workspace. Read selected folder files under input/ and put results under output/.',
  parameters: [{ name: 'workspace', label: 'Selected folder ID or workflow', kind: 'text', default: 'workflow' },
    { name: 'script', label: 'Python script', kind: 'text', required: true }],
  steps: [{ capability: pythonTarget, inputs: { request: { source: 'run' } } }],
};

export function workflowPythonFiles(references: LocalReferences, grant: LocalReference) {
  if (!grant.directory) throw new Error('Expected a workspace folder');
  const copied = references.externalSelection(grant, 4 * 1024 * 1024, 1024 * 1024, 64);
  if (!('files' in copied)) throw new Error('The selected folder is unavailable');
  return new Map(copied.files.map(({ path, data }) => [path, Buffer.from(data, 'base64')]));
}

export async function runWorkflowPython(root: string, script: string, params: unknown, workspace: ReadonlyMap<string, Uint8Array>,
  signal: AbortSignal, current: () => void, projectProfile?: string) {
  const worker = new Map([
    ['payload/run_python.py', readFileSync(atRepo('workers/workflows/run_python.py'))],
    ['payload/parameters.json', Buffer.from(JSON.stringify(params ?? {}))],
  ]);
  const files = new Map<string, Buffer>();
  let total = 0;
  const result = await runPythonJob(root, worker, { entry: 'run_python.py', timeoutMs: 35_000, dependencies: [] },
    script, signal, current, async (method, args) => {
      current();
      const { name, base64 } = args;
      if (method !== 'workflow.output' || Object.keys(args).length !== 2 || !validOutputName(name) || files.has(name) ||
          files.size >= 8 || typeof base64 !== 'string' || base64.length > Math.ceil(fileWriteLimit / 3) * 4) {
        throw new Error('Invalid workflow output');
      }
      const bytes = Buffer.from(base64, 'base64');
      total += bytes.length;
      if (total > fileWriteLimit || bytes.toString('base64') !== base64) throw new Error('Invalid workflow output');
      files.set(name, bytes);
      return null;
    }, undefined, undefined, workspace, projectProfile);
  current();
  const receipt = objectRecord(result);
  if (typeof receipt?.output !== 'string' || receipt.output.length > 12_000 ||
      receipt.data !== null && !objectRecord(receipt.data)) throw new Error('Invalid program result');
  const reported = [...files].map(([name, bytes]) => ({ name, path: 'output/' + name, bytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex') }));
  return { files, result: { exit_code: 0, timed_out: false, output: receipt.output, data: receipt.data, files: reported } };
}
