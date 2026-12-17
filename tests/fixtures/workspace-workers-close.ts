// Child process for workspace-workers-close.test.ts: starts reusable workspace threads whose project file workers
// (Python) stay alive, reports them, then closes the threads as the launcher does when its service stops.
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { closeWorkspaceWorkers, workspaceTask } from '../../apps/adapter/src/runs/workspace-task.ts';

const root = mkdtempSync(join(process.argv[2], 'workspace-'));
await Promise.all([1, 2, 3].map(index => workspaceTask('prepareSession',
  [root, join(root, 'agents', `agent-${index}`), 'session', false, []], AbortSignal.timeout(60_000))));
process.stdout.write('ready\n');
const input = createInterface({ input: process.stdin });
for await (const line of input) {
  if (line !== 'close') continue;
  await closeWorkspaceWorkers();
  process.stdout.write('closed\n');
  input.close();
}
