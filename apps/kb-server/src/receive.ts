import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { emptyOid, idPattern, memberPattern, oidPattern } from './config.ts';
import { branchName, sensitive } from './push-scan.ts';
import { State, type Push } from './state.ts';

export function retainCommits(oids: string[], cwd?: string) {
  const commits = [...new Set(oids)].filter(oid => oidPattern.test(oid) && oid !== emptyOid);
  if (!commits.length) return;
  // Git removes a deleted branch's reflog. Keep its commits reachable under hidden refs so GC cannot discard them.
  execFileSync('git', ['update-ref', '--stdin'], { cwd, windowsHide: true, timeout: 10_000,
    input: commits.map(oid => `update refs/oep-history/${oid} ${oid}\n`).join(''), stdio: ['pipe', 'ignore', 'ignore'] });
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
    state.recordPushes(entries);
  } finally {
    state.close();
    retainCommits(entries.map(push => push.oldOid));
  }
}
