import { constants, lstatSync, realpathSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HttpError } from '../http/errors.ts';
import { classify } from '../knowledge-git/git.ts';
import { diffSide, gitCommand, gitMetadata, gitOnPath, projectDiffBytes, projectGitBase, projectGitFilters,
  projectPathKey } from './project-file-git.ts';
import { projectRepoUrl } from './project-repository.ts';
import { openWorkspaceFile, scopedPath } from './workspace.ts';

type Branch = { ref: string; name: string; remote?: string };
type Change = { path: string; added: number; removed: number };
const heads = 'refs/heads/';
const tracking = 'refs/remotes/';
const localConfig: [string, string][] = [
  ['core.hooksPath', '/dev/null'], ['core.askPass', ''], ['core.sshCommand', 'ssh -o BatchMode=yes'],
  ['submodule.recurse', 'false'], ['push.recurseSubmodules', 'no'], ['gc.auto', '0'], ['maintenance.auto', 'false'],
  ['core.symlinks', 'false'], ['core.longpaths', 'true'], ['http.followRedirects', 'false'],
];
const diffArgs = ['--numstat', '-z', '--no-renames', '--no-ext-diff', '--no-textconv', '--ignore-submodules=all'];
const nul = (data: Buffer) => data.toString('utf8').split('\0').filter(Boolean);
const optional = (result: Promise<Buffer>, codes: number[] = [1]) => result.catch(error => {
  if (!codes.includes(error.code)) throw error;
  return Buffer.alloc(0);
});
const errorOutput = (error: unknown) => {
  const { stderr, stdout } = error as { stderr?: Buffer; stdout?: Buffer };
  return `${stderr ?? ''}\n${stdout ?? ''}`;
};

function checkedPath(root: string, path: string) {
  if (path.includes('\ufffd') || path.split('/').some(part => part.toLowerCase() === '.git')) return false;
  try { scopedPath(root, path, 'project-preview'); return true; } catch { return false; }
}

function within(root: string, path: string) {
  const suffix = relative(projectPathKey(root), projectPathKey(path));
  return !isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith('..' + sep);
}

function workingSide(root: string, path: string) {
  const file = scopedPath(root, path, 'project-preview');
  try {
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat) return { kind: 'text', text: '' } as const;
    if (!stat.isFile() || projectPathKey(realpathSync.native(file)) !== projectPathKey(file)) return { kind: 'binary' } as const;
    if (stat.size > projectDiffBytes) return { kind: 'large' } as const;
    return diffSide(openWorkspaceFile(root, path, projectDiffBytes, undefined, 'project-preview').data);
  } catch { return { kind: 'unavailable' } as const; }
}

async function addedLines(root: string, path: string) {
  const file = scopedPath(root, path, 'project-preview');
  try {
    const before = lstatSync(file, { bigint: true });
    if (!before.isFile() || before.nlink !== 1n || projectPathKey(realpathSync.native(file)) !== projectPathKey(file)) return 0;
    const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const current = await handle.stat({ bigint: true });
      if (current.ino !== before.ino || current.dev !== before.dev || current.nlink !== 1n) return 0;
      let lines = 0;
      let last;
      for await (const bytes of handle.createReadStream({ autoClose: false }) as AsyncIterable<Buffer>) {
        // Git's default binary check looks for NUL in the first 8,000 bytes.
        if (last === undefined && bytes.subarray(0, 8000).includes(0)) return 0;
        for (let offset = bytes.indexOf(10); offset >= 0; offset = bytes.indexOf(10, offset + 1)) lines++;
        last = bytes.at(-1);
      }
      return lines + Number(last !== undefined && last !== 10);
    } finally { await handle.close(); }
  } catch { return 0; }
}

export async function projectPanelGit(root: string, dataRoot: string, defaultBranch: string | null,
  input: Record<string, unknown>, signal: AbortSignal) {
  const { action, ref, dirty, name, message, base, path, ...extra } = input;
  const fields = { ref, dirty, name, message, base, path };
  const allowed: Record<string, (keyof typeof fields)[]> = { status: [], init: [], switch: ['ref', 'dirty'],
    create: ['name', 'dirty'], push: [], 'commit-push': ['message'], pull: [], changes: ['base'], diff: ['base', 'path'] };
  if (typeof action !== 'string' || !Object.hasOwn(allowed, action) || Object.keys(extra).length ||
      Object.entries(fields).some(([key, value]) => value !== undefined && !allowed[action].includes(key as keyof typeof fields)) ||
      dirty !== undefined && dirty !== 'carry' && dirty !== 'stash' ||
      (action === 'changes' || action === 'diff') && base !== 'head' && base !== 'comparison' ||
      action === 'diff' && (typeof path !== 'string' || !checkedPath(root, path)) ||
      action === 'commit-push' && (typeof message !== 'string' || !message.trim() || message.length > 4000 || message.includes('\0'))) {
    throw new HttpError(400, 'invalid-json');
  }

  const executable = gitOnPath('git');
  if (!executable) throw new HttpError(503, 'project-git-missing');
  const metadata = gitMetadata(root);
  const dotGit = resolve(root, '.git');
  if (!metadata) {
    if (lstatSync(dotGit, { throwIfNoEntry: false })) throw new HttpError(409, 'project-git-panel-metadata');
    if (action === 'status') return { repository: false };
    if (action !== 'init') throw new HttpError(409, 'project-git-panel-not-repo');
    const git = gitCommand(root, dotGit, executable, signal, { owner: true, protocols: '', overrides: localConfig });
    try { await git(['init', '--template=', ...(defaultBranch ? ['--initial-branch=' + defaultBranch] : [])]); }
    catch { throw new HttpError(409, 'project-git-panel-failed'); }
    return {};
  }
  if (action === 'init') throw new HttpError(409, 'project-git-panel-initialized');

  let committed = false;
  let stashed = false;
  try {
    const raw = gitCommand(root, metadata, executable, signal, { owner: true, protocols: '', overrides: localConfig });
    if ((await raw(['rev-parse', '--is-bare-repository'])).toString().trim() !== 'false') {
      throw new HttpError(409, 'project-git-panel-metadata');
    }
    const filters = await projectGitFilters(raw);
    const git = (args: string[]) => raw(args, undefined, filters);
    const rev = async (ref: string) => (await optional(git(['rev-parse', '--verify', '-q', '--end-of-options', ref + '^{commit}']))).toString().trim();
    const [head, current, refs, remotes, porcelain] = await Promise.all([
      rev('HEAD'), optional(git(['symbolic-ref', '-q', 'HEAD'])),
      git(['for-each-ref', '--format=%(refname)%00%(symref)%00%(upstream)%00%(upstream:remotename)%00%(upstream:remoteref)', heads, tracking]),
      git(['remote']), git(['status', '--porcelain=v2', '-z', '--no-renames', '--untracked-files=all', '--ignore-submodules=all']),
    ]);
    const branch = current.toString().trim().slice(heads.length);
    const local: Branch[] = [];
    const remote: Branch[] = [];
    const remoteNames = remotes.toString().trim().split('\n').filter(Boolean).sort((a, b) => b.length - a.length);
    let upstream = '', upstreamRemote = '', upstreamBranch = '';
    const defaults = new Map<string, string>();
    for (const line of refs.toString().trimEnd().split('\n').filter(Boolean)) {
      const [ref, symref, track, remoteName, remoteRef] = line.split('\0');
      if (ref.startsWith(heads)) {
        local.push({ ref, name: ref.slice(heads.length) });
        if (ref === heads + branch) [upstream, upstreamRemote, upstreamBranch] = [track, remoteName, remoteRef];
      } else {
        const owner = remoteNames.find(name => ref.startsWith(tracking + name + '/'));
        if (!owner) continue;
        if (!symref) remote.push({ ref, name: ref.slice(tracking.length + owner.length + 1), remote: owner });
        else if (ref === tracking + owner + '/HEAD') defaults.set(owner, symref);
      }
    }
    const entries = nul(porcelain);
    const hasChanges = entries.length > 0;
    const untracked = entries.filter(record => record.startsWith('? ')).map(record => record.slice(2));
    const preferredRemote = remoteNames.includes('origin') ? 'origin' : remoteNames.length === 1 ? remoteNames[0] : '';
    const hasRemote = remoteNames.length > 0;
    const upstreamTip = upstream ? await rev(upstream) : '';
    const configured = defaultBranch && [preferredRemote && tracking + preferredRemote + '/' + defaultBranch, heads + defaultBranch]
      .find(ref => local.some(branch => branch.ref === ref) || remote.some(branch => branch.ref === ref));
    const comparisonRef = upstreamTip ? upstream : configured || defaults.get(preferredRemote) ||
      [...remote, ...local].find(branch => ['main', 'master'].includes(branch.name))?.ref;
    const comparison = comparisonRef ? await rev(comparisonRef) : '';

    const untrackedLines = new Map<string, Promise<number>>();
    async function changes(tip: string) {
      const found = new Map<string, Change>();
      const additions = tip ? untracked : nul(await git(['ls-files', '-z', '--cached', '--others', '--exclude-standard']));
      if (tip) for (const record of nul(await git(['diff', ...diffArgs, tip, '--']))) {
        const match = /^(\d+|-)\t(\d+|-)\t([\s\S]+)$/.exec(record);
        if (!match || !checkedPath(root, match[3])) continue;
        found.set(match[3], { path: match[3], added: Number(match[1]) || 0, removed: Number(match[2]) || 0 });
      }
      for (const path of new Set(additions)) {
        if (!checkedPath(root, path)) continue;
        if (!tip && !lstatSync(scopedPath(root, path, 'project-preview'), { throwIfNoEntry: false })) continue;
        if (!untrackedLines.has(path)) untrackedLines.set(path, addedLines(root, path));
        const added = await untrackedLines.get(path)!;
        const before = found.get(path);
        found.set(path, { path, added: (before?.added ?? 0) + added, removed: before?.removed ?? 0 });
      }
      return [...found.values()];
    }

    if (action === 'status') {
      const totals = (files: Change[]) => files.reduce((total, file) => ({ added: total.added + file.added,
        removed: total.removed + file.removed }), { added: 0, removed: 0 });
      const [working, relativeChanges, divergence] = await Promise.all([changes(head), comparison ? changes(comparison) : undefined,
        upstreamTip && head ? git(['rev-list', '--left-right', '--count', `${head}...${upstreamTip}`]) : undefined]);
      const counts = divergence?.toString().trim().split(/\s+/).map(Number);
      return { repository: true, branch, localBranches: local, remoteBranches: remote, head: Boolean(head), dirty: hasChanges, hasRemote,
        upstream: upstream ? upstream.replace(/^(refs\/heads\/|refs\/remotes\/)/, '') : '',
        ...(counts && { ahead: counts[0], behind: counts[1] }), working: totals(working),
        ...(comparison && { comparison: { ref: comparisonRef!.replace(/^(refs\/heads\/|refs\/remotes\/)/, ''),
          ...totals(relativeChanges!) } }) };
    }
    if (action === 'changes' || action === 'diff') {
      const tip = base === 'head' ? head : comparison;
      if (base === 'comparison' && !tip) throw new HttpError(404, 'project-git-branch-not-found');
      if (action === 'changes') return { files: await changes(tip) };
      const before = await projectGitBase(root, tip || undefined, path as string, signal);
      if (before.kind !== 'text') return before;
      const after = workingSide(root, path as string);
      return after.kind === 'text' ? { kind: 'diff', before: before.text, after: after.text } : after;
    }

    if (action === 'switch' || action === 'create') {
      const target = action === 'switch' ? [...local, ...remote].find(item => item.ref === ref) : undefined;
      if (action === 'switch' && !target) throw new HttpError(404, 'project-git-branch-not-found');
      const localName = target ? target.name : name;
      if (typeof localName !== 'string' || !localName || localName.startsWith('-') || localName.length > 255 ||
          !(await optional(git(['check-ref-format', '--normalize', heads + localName]), [1])).equals(Buffer.from(heads + localName + '\n'))) {
        throw new HttpError(400, 'project-git-panel-branch-name');
      }
      if (target && !target.remote && branch === localName) return {};
      if ((action === 'create' || target && target.remote) && local.some(branch => branch.name === localName)) {
        throw new HttpError(409, 'project-git-panel-branch-exists');
      }
      if (hasChanges && !dirty) throw new HttpError(409, 'project-git-panel-dirty');
      if (hasChanges && dirty === 'stash') {
        if (!head) throw new HttpError(409, 'project-git-panel-stash-unborn');
        await git(['stash', 'push', '--include-untracked']);
        stashed = true;
      }
      const switchArgs = target && target.remote ? ['--track', '-c', localName, target.ref] :
        action === 'create' ? ['-c', localName] : [localName];
      await git(['switch', '--no-guess', '--no-overwrite-ignore', ...switchArgs]);
      return { stashed };
    }

    if (!branch) throw new HttpError(409, 'project-git-panel-detached');
    if (!hasRemote && upstreamRemote !== '.') throw new HttpError(409, 'project-git-panel-no-remote');
    const destination = upstreamRemote || preferredRemote;
    if (!destination) throw new HttpError(409, 'project-git-panel-remote-ambiguous');
    if (action === 'pull' && (!upstreamRemote || !upstreamBranch)) throw new HttpError(409, 'project-git-panel-no-upstream');
    if (action !== 'pull' && (!remoteNames.includes(destination) || destination.startsWith('-'))) {
      throw new HttpError(409, 'project-git-panel-no-remote');
    }
    const remoteRef = upstreamBranch || heads + branch;
    if (!remoteRef.startsWith(heads) || !destination || destination.startsWith('-')) throw new HttpError(409, 'project-git-panel-failed');

    if (destination === '.') {
      await git(['merge', '--ff-only', '--no-overwrite-ignore', upstream]);
      return {};
    }
    const pushing = action !== 'pull';
    const urls = (await git(['remote', 'get-url', ...(pushing ? ['--push'] : []), '--all', destination])).toString().trimEnd().split('\n');
    for (const url of urls) {
      if (projectRepoUrl(url)) continue;
      try {
        const candidate = url.startsWith('file:') ? fileURLToPath(url) : resolve(root, url);
        const physical = realpathSync.native(candidate);
        // Local transport is limited to independent bare repositories, outside OEP's working copies.
        if (!url || within(dataRoot, physical) || within(root, physical) || gitMetadata(physical) ||
            !lstatSync(resolve(physical, 'HEAD')).isFile() || !lstatSync(resolve(physical, 'objects')).isDirectory()) throw new Error();
      } catch { throw new HttpError(409, 'project-git-panel-remote-unsupported'); }
    }
    const credentialHelpers: [string, string][] = [['credential.helper', '']];
    for (const scope of ['--system', '--global']) {
      const values = await optional(raw(['config', scope, '--includes', '-z', '--get-all', 'credential.helper']), [1, 128]);
      for (const helper of values.toString().slice(0, -1).split('\0')) {
        if (values.length) credentialHelpers.push(['credential.helper', helper]);
      }
    }
    const network = gitCommand(root, metadata, executable, signal, { owner: true, protocols: 'https:ssh:file',
      overrides: [...localConfig, ...credentialHelpers] });

    if (pushing) {
      if (action === 'commit-push' && hasChanges) {
        await git(['add', '-A', '--', '.']);
        try { await git(['commit', '--no-gpg-sign', '-m', (message as string).trim()]); }
        catch (error) {
          if (/tell me who you are|author identity unknown|unable to auto-detect email/i.test(errorOutput(error))) {
            throw new HttpError(409, 'project-git-panel-author');
          }
          throw error;
        }
        committed = true;
      }
      if (!head && !committed) throw new HttpError(409, 'project-git-panel-no-commit');
      await network(['push', '--porcelain', '--no-follow-tags', '--no-mirror', '--receive-pack=git-receive-pack',
        ...(!upstreamRemote ? ['--set-upstream'] : []), '--', destination, `${heads}${branch}:${remoteRef}`], undefined, filters);
    } else {
      await network(['fetch', '--no-tags', '--no-recurse-submodules', '--upload-pack=git-upload-pack', '--', destination, remoteRef], undefined, filters);
      if (!head) throw new HttpError(409, 'project-git-panel-no-commit');
      await git(['merge', '--ff-only', '--no-overwrite-ignore', 'FETCH_HEAD']);
    }
    return { committed };
  } catch (error) {
    signal.throwIfAborted();
    const output = errorOutput(error);
    const kind = classify(output);
    const fault = error instanceof HttpError ? error :
      /not possible to fast-forward|diverging branches/i.test(output) ? new HttpError(409, 'project-git-panel-diverged') :
      /would be overwritten|would be removed|local changes|unmerged files|resolve your current index/i.test(output) ?
        new HttpError(409, 'project-git-panel-blocked') :
      kind === 'auth' || /could not read (username|password)|permission denied \(publickey\)|terminal prompts disabled/i.test(output) ?
        new HttpError(403, 'project-git-panel-auth') : kind === 'offline' ? new HttpError(502, 'project-git-offline') :
      /rejected|non-fast-forward|failed to push some refs/i.test(output) ? new HttpError(409, 'project-git-panel-rejected') :
      new HttpError(409, 'project-git-panel-failed');
    // A completed stash or commit survives a later failure. Return its outcome along with the Git error code.
    if (stashed || committed) return { stashed, committed, issue: fault.detail };
    throw fault;
  }
}
