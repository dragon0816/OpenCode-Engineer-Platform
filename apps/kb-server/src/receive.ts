import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { emptyOid, idPattern, memberPattern, oidPattern } from './config.ts';
import { branchName, sensitive } from './push-scan.ts';
import { State, type Push } from './state.ts';

// Hidden history refs add `refs/oep-history/<oid>.lock` (57 characters) under each repository, the longest path
// the KB server writes. Git for Windows refuses paths over 260 characters unless core.longpaths is on; other
// platforms ignore the setting.
export const longPaths = ['-c', 'core.longpaths=true'];

export function retainCommits(updates: Pick<Push, 'oldOid' | 'newOid'>[], cwd?: string, env?: NodeJS.ProcessEnv) {
  const commits = new Set<string>();
  for (const { oldOid, newOid } of updates) {
    if (!oidPattern.test(oldOid) || !oidPattern.test(newOid)) throw new Error('Invalid KB branch OID.');
    if (oldOid === emptyOid || oldOid === newOid) continue;
    if (newOid !== emptyOid) {
      const result = spawnSync('git', [...longPaths, 'merge-base', '--is-ancestor', oldOid, newOid],
        { cwd, env, windowsHide: true, timeout: 10_000, stdio: 'ignore' });
      if (result.status === 0) continue;
      if (result.status !== 1) throw new Error('Could not check KB branch ancestry.');
    }
    commits.add(oldOid);
  }
  if (!commits.size) return;
  // Git removes a deleted branch's reflog. Keep its commits reachable under hidden refs so GC cannot discard them.
  execFileSync('git', [...longPaths, 'update-ref', '--stdin'], { cwd, env, windowsHide: true, timeout: 10_000,
    input: [...commits].map(oid => `update refs/oep-history/${oid} ${oid}\n`).join(''), stdio: ['pipe', 'ignore', 'ignore'] });
}

export function recordReceive(kb: string, stateFile: string) {
  const pusher = process.env.GITEA_PUSHER_NAME;
  if (!idPattern.test(kb) || !pusher || !memberPattern.test(pusher)) return;
  const time = new Date().toISOString();
  const entries: Push[] = [];
  const seen = new Set<string>();
  for (const line of readFileSync(0, 'utf8').trimEnd().split('\n')) {
    const [oldOid, newOid, ref] = line.trimEnd().split(' ');
    if (!oidPattern.test(oldOid) || !oidPattern.test(newOid) || !ref?.startsWith('refs/heads/') || sensitive(ref)) continue;
    const branch = ref.slice(11);
    if (!branchName(branch) || seen.has(branch)) continue;
    seen.add(branch);
    entries.push({ kb, branch, oldOid, newOid, pusher, time });
  }
  const state = new State(stateFile);
  try {
    if (!state.kb(kb) || !state.member(pusher)) return;
    retainCommits(entries);
    state.recordPushes(entries);
  } finally {
    state.close();
  }
}
