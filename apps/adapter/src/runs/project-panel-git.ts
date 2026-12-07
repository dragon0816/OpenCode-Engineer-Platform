import { createHash } from 'node:crypto';
import { appendFileSync, constants, lstatSync, mkdirSync, realpathSync } from 'node:fs';
import { copyFile, mkdtemp, open, readFile, rename, rm, rmdir, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { HttpError } from '../http/errors.ts';
import { classify } from '../knowledge-git/git.ts';
import { diffSide, gitCommand, gitMetadata, gitOnPath, projectDiffBytes, projectGitBase, projectGitFilters,
  parseProjectPorcelain, projectPathKey } from './project-file-git.ts';
import { projectRepoUrl } from './project-repository.ts';
import { openWorkspaceFile, scopedPath } from './workspace.ts';

type Branch = { ref: string; name: string; remote?: string };
type Change = { path: string; added: number; removed: number };
const heads = 'refs/heads/';
const tracking = 'refs/remotes/';
const localConfig: [string, string][] = [
  ['core.hooksPath', '/dev/null'], ['core.askPass', ''],
  ['submodule.recurse', 'false'], ['push.recurseSubmodules', 'no'], ['gc.auto', '0'], ['maintenance.auto', 'false'],
  ['core.longpaths', 'true'], ['http.followRedirects', 'initial'], ['http.lowSpeedLimit', '1'], ['http.lowSpeedTime', '120'],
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
type Git = ReturnType<typeof gitCommand>;
type Config = [string, string];
const filterKey = /^(filter\..+)\.(clean|smudge|process|required)$/;
const oepPath = /^\.oep(?:\/|$)/i;

async function configEntries(git: Git, scope: string[], pattern: string): Promise<Config[]> {
  const values = await optional(git(['config', ...scope, '--includes', '-z', '--get-regexp', pattern]), scope.length ? [1, 128] : [1]);
  return nul(values).map(record => {
    const newline = record.indexOf('\n');
    return newline < 0 ? [record, ''] : [record.slice(0, newline), record.slice(newline + 1)];
  });
}

function enclosingRepo(root: string) {
  for (let parent = dirname(root); parent !== root; root = parent, parent = dirname(parent)) {
    if (lstatSync(resolve(parent, '.git'), { throwIfNoEntry: false })) return true;
  }
  return false;
}

function sshOptions(configured: string) {
  const fromEnv = process.env.GIT_SSH_COMMAND;
  const program = process.env.GIT_SSH;
  const command = fromEnv || configured || (program && '"' + program.replaceAll('\\', '/') + '"') || 'ssh';
  // Append options for OpenSSH. Leave custom transports and non-OpenSSH implementations to their owner configuration.
  if (process.env.GIT_SSH_VARIANT && process.env.GIT_SSH_VARIANT !== 'ssh' ||
      !/^(?:"(?:[^"\r\n]*[/\\])?ssh(?:\.exe)?"|'(?:[^'\r\n]*[/\\])?ssh(?:\.exe)?'|(?:[^\s;&|]*[/\\])?ssh(?:\.exe)?)(?:\s|$)/i.test(command) ||
      /[\r\n;&|]/.test(command)) return;
  return command + ' -o ConnectTimeout=15 -o BatchMode=yes -o ServerAliveInterval=15 -o ServerAliveCountMax=4';
}

async function retryIndexInstall(operation: () => Promise<void>) {
  const backoff = [25, 50, 100, 200, 400, 800, 1200];
  for (let attempt = 0; ; attempt++) {
    try { return await operation(); }
    catch (error) {
      if (attempt === backoff.length || !['EPERM', 'EACCES', 'EBUSY'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      await delay(backoff[attempt]);
    }
  }
}

async function withReviewIndex(metadata: string, dataRoot: string,
  commit: (index: string) => Promise<void>) {
  const index = join(metadata, 'index');
  const lock = index + '.lock';
  const scratch = await mkdtemp(join(dataRoot, 'project-git-index-'));
  const temporary = join(scratch, 'index');
  try {
    const handle = await open(lock, 'wx');
    const owner = await handle.stat({ bigint: true }).catch(async error => {
      await handle.close().catch(() => {});
      throw error;
    });
    const stillOwned = () => {
      const current = lstatSync(lock, { bigint: true, throwIfNoEntry: false });
      return current?.ino === owner.ino && current.dev === owner.dev;
    };
    let installed = false;
    try {
      try { await copyFile(index, temporary); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      await commit(temporary);
      try {
        const { atimeMs, mtimeMs } = await stat(temporary);
        const data = await readFile(temporary);
        await retryIndexInstall(async () => {
          // Explicit offsets let a retry restart after a partial write.
          for (let offset = 0; offset < data.length;) {
            const { bytesWritten } = await handle.write(data, offset, data.length - offset, offset);
            if (!bytesWritten) throw new Error('Git index write made no progress');
            offset += bytesWritten;
          }
          await handle.utimes(atimeMs / 1000, mtimeMs / 1000);
        });
        await handle.close();
        await retryIndexInstall(async () => {
          if (!stillOwned()) throw new Error('Git index lock changed during installation');
          await rename(lock, index);
        });
        installed = true;
      } catch {
        throw new HttpError(409, 'project-git-panel-index-outdated');
      }
    } finally {
      await handle.close().catch(() => {});
      if (!installed) {
        try { if (stillOwned()) await rm(lock, { force: true }); } catch { /* best effort */ }
      }
    }
  } finally {
    await Promise.allSettled([rm(temporary, { force: true }), rm(temporary + '.lock', { force: true })]);
    await rmdir(scratch).catch(() => {});
  }
}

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
  const { action, ref, dirty, name, message, base, path, staging, nested, ...extra } = input;
  const fields = { ref, dirty, name, message, base, path, staging, nested };
  const allowed: Record<string, (keyof typeof fields)[]> = { status: [], init: ['nested'], switch: ['ref', 'dirty'],
    create: ['name', 'dirty'], push: [], 'commit-push': ['message', 'staging'], pull: [], changes: ['base'], diff: ['base', 'path'] };
  if (typeof action !== 'string' || !Object.hasOwn(allowed, action) || Object.keys(extra).length ||
      Object.entries(fields).some(([key, value]) => value !== undefined && !allowed[action].includes(key as keyof typeof fields)) ||
      dirty !== undefined && dirty !== 'carry' && dirty !== 'stash' ||
      (action === 'changes' || action === 'diff') && base !== 'head' && base !== 'comparison' ||
      action === 'diff' && (typeof path !== 'string' || !checkedPath(root, path)) ||
      nested !== undefined && nested !== true ||
      action === 'commit-push' && (typeof staging !== 'string' || !/^[a-f\d]{64}$/.test(staging) ||
        typeof message !== 'string' || !message.trim() || message.length > 4000 || message.includes('\0'))) {
    throw new HttpError(400, 'invalid-json');
  }

  const executable = gitOnPath('git');
  if (!executable) throw new HttpError(503, 'project-git-missing');
  const metadata = gitMetadata(root);
  const dotGit = resolve(root, '.git');
  if (!metadata) {
    const marker = lstatSync(dotGit, { throwIfNoEntry: false });
    if (marker?.isFile()) throw new HttpError(409, 'project-git-panel-worktree');
    if (marker) throw new HttpError(409, 'project-git-panel-metadata');
    const inside = enclosingRepo(root);
    if (action === 'status') return { repository: false, ...(inside && { nested: true }) };
    if (action !== 'init') throw new HttpError(409, 'project-git-panel-not-repo');
    if (inside && !nested) throw new HttpError(409, 'project-git-panel-nested');
    const git = gitCommand(root, dotGit, executable, signal, { owner: true, protocols: '', overrides: localConfig });
    try { await git(['init', '--template=', ...(defaultBranch ? ['--initial-branch=' + defaultBranch] : [])]); }
    catch { throw new HttpError(409, 'project-git-panel-failed'); }
    try {
      mkdirSync(resolve(dotGit, 'info'), { recursive: true });
      appendFileSync(resolve(dotGit, 'info/exclude'), '\n/.oep/\n');
    } catch { return { warning: 'exclude' }; }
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
    const credentialPattern = '^credential(\\..+)?\\.helper$';
    const [disabled, system, global, credentialConfig, filterConfig] = await Promise.all([
      projectGitFilters(raw), ...['--system', '--global'].map(scope =>
        configEntries(raw, [scope], `^filter\\.|${credentialPattern}`)), configEntries(raw, [], credentialPattern),
      configEntries(raw, [], '^filter\\.'),
    ]);
    const trusted = new Map([...system, ...global].filter(([key]) => filterKey.test(key)));
    const configuredKeys = new Set(filterConfig.map(([key]) => key));
    // An empty process key masks one-shot clean and smudge commands in Git. Only reset a process key when it exists.
    const filters = [...disabled.filter(([key]) => !key.endsWith('.process') || configuredKeys.has(key))
      .map(([key, value]): Config => [key, trusted.get(key) ?? value]),
      ...[...trusted].filter(([key]) => !disabled.some(([blocked]) => key === blocked))];
    const writableFilters = filters.map(([key, value]): Config => [key, key.endsWith('.required') ? 'true' : value]);
    const git = (args: string[]) => raw(args, undefined, filters);
    const writeGit = (args: string[], input?: Buffer) => raw(args, undefined, writableFilters, input);
    async function checkFilters(paths: string[], source?: string) {
      if (!paths.length) return;
      const values = (await raw(['check-attr', '-z', ...(source ? ['--source=' + source] : []), 'filter', '--stdin'],
        undefined, filters, Buffer.from(paths.join('\0') + '\0'))).toString('utf8').split('\0');
      for (let i = 2; i < values.length - 1; i += 3) {
        const driver = values[i];
        if (!['unspecified', 'unset', 'set'].includes(driver) && !trusted.get(`filter.${driver}.process`) &&
            !(trusted.get(`filter.${driver}.clean`) && trusted.get(`filter.${driver}.smudge`) &&
              !configuredKeys.has(`filter.${driver}.process`))) {
          throw new HttpError(409, 'project-git-panel-filter');
        }
      }
    }
    const rev = async (ref: string) => (await optional(git(['rev-parse', '--verify', '-q', '--end-of-options', ref + '^{commit}']))).toString().trim();
    const stagedNames = ['diff', '--cached', '--name-only', '-z', '--no-renames', '--ignore-submodules=dirty'];
    const [head, current, refs, remotes, porcelain, staged] = await Promise.all([
      rev('HEAD'), optional(git(['symbolic-ref', '-q', 'HEAD'])),
      git(['for-each-ref', '--format=%(refname)%00%(symref)%00%(upstream)%00%(upstream:remotename)%00%(upstream:remoteref)', heads, tracking]),
      git(['remote']), git(['status', '--porcelain=v2', '-z', '--no-renames', '--untracked-files=all', '--ignore-submodules=all']),
      git(stagedNames).then(nul),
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
    const hasChanges = entries.length > 0 || staged.length > 0;
    const untracked = entries.filter(record => record.startsWith('? ')).map(record => record.slice(2));
    const changedPaths = [...new Set([...parseProjectPorcelain(porcelain.toString('utf8'), true).keys(), ...staged])];
    // Git reports an embedded checkout as a directory but would stage it as a gitlink without the slash.
    const commitFiles = changedPaths.filter(path => !oepPath.test(path) &&
      !(path.endsWith('/') && lstatSync(resolve(root, path, '.git'), { throwIfNoEntry: false }))).sort();
    const stagingDigest = createHash('sha256').update(JSON.stringify([branch, head, commitFiles])).digest('hex');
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
        staging: { digest: stagingDigest, files: commitFiles },
        ...(comparison && { comparison: { ref: comparisonRef!.replace(/^(refs\/heads\/|refs\/remotes\/)/, ''),
          ...totals(relativeChanges!) } }) };
    }

    async function checkCheckout(tip?: string) {
      const incoming = head && tip ? nul(await git(['diff', '--name-only', '-z', '--no-renames', '--no-ext-diff', '--no-textconv', head, tip, '--'])) :
        tip ? nul(await git(['ls-tree', '-r', '--name-only', '-z', tip])) : [];
      const paths = [...new Set([...changedPaths, ...incoming])];
      await checkFilters(paths);
      if (tip) await checkFilters(paths, tip);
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
      await checkCheckout(target ? await rev(target.ref) : head);
      if (hasChanges && dirty === 'stash') {
        if (!head) throw new HttpError(409, 'project-git-panel-stash-unborn');
        await writeGit(['stash', 'push', '--include-untracked']);
        stashed = true;
      }
      const switchArgs = target && target.remote ? ['--track', '-c', localName, target.ref] :
        action === 'create' ? ['-c', localName] : [localName];
      await writeGit(['switch', '--no-guess', '--no-overwrite-ignore', ...switchArgs]);
      return { stashed };
    }

    if (!branch) throw new HttpError(409, 'project-git-panel-detached');
    if (!hasRemote && upstreamRemote !== '.') throw new HttpError(409, 'project-git-panel-no-remote');
    const destination = upstreamRemote || preferredRemote;
    if (!destination) throw new HttpError(409, 'project-git-panel-remote-ambiguous');
    if (action !== 'pull' && (!remoteNames.includes(destination) || destination.startsWith('-'))) {
      throw new HttpError(409, 'project-git-panel-no-remote');
    }
    const remoteRef = upstreamBranch || heads + branch;
    const mergeConfig = await optional(git(['config', '-z', '--get-all', `branch.${branch}.merge`]));
    const mergeRefs = mergeConfig.length ? mergeConfig.toString('utf8').slice(0, -1).split('\0') : [];
    if (mergeRefs.length > 1 || [...new Set([remoteRef, ...mergeRefs])].some(ref => !ref.startsWith(heads) || /[:*]/.test(ref))) {
      throw new HttpError(409, 'project-git-panel-upstream-invalid');
    }
    for (const ref of new Set([remoteRef, ...mergeRefs])) {
      if (!(await optional(git(['check-ref-format', '--normalize', ref]))).equals(Buffer.from(ref + '\n'))) {
        throw new HttpError(409, 'project-git-panel-upstream-invalid');
      }
    }
    if (action === 'pull' && (!upstreamRemote || !upstreamBranch)) throw new HttpError(409, 'project-git-panel-no-upstream');
    if (!destination || destination.startsWith('-')) throw new HttpError(409, 'project-git-panel-failed');

    if (destination === '.') {
      await checkCheckout(upstreamTip);
      await writeGit(['merge', '--ff-only', '--no-overwrite-ignore', upstream]);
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
    const credentialHelpers: Config[] = [...new Set(['credential.helper', ...credentialConfig.map(([key]) => key)])]
      .map(key => [key, '']);
    credentialHelpers.push(...[...system, ...global].filter(([key]) => key.endsWith('.helper')));
    const configuredSsh = (await optional(raw(['config', '--get', 'core.sshCommand']))).toString().trimEnd();
    const network = gitCommand(root, metadata, executable, signal, { owner: true, protocols: 'https:ssh:file',
      overrides: [...localConfig, ...credentialHelpers], sshCommand: sshOptions(configuredSsh) });

    if (pushing) {
      if (action === 'commit-push') {
        if (staging !== stagingDigest) throw new HttpError(409, 'project-git-panel-staging-changed');
        if (staged.some(path => oepPath.test(path))) throw new HttpError(409, 'project-git-panel-state-staged');
        if (!commitFiles.length) throw new HttpError(409, 'project-git-panel-nothing');
        await checkFilters(commitFiles);
        const unstaged = new Set([...untracked, ...nul(await git(['diff', '--name-only', '-z', '--no-renames', '--no-ext-diff', '--no-textconv']))]);
        const workPaths = commitFiles.filter(path => unstaged.has(path));
        await withReviewIndex(metadata, dataRoot, async indexFile => {
          const alternate = gitCommand(root, metadata, executable, signal, { owner: true, protocols: '', indexFile,
            overrides: [...localConfig, ['core.splitIndex', 'false']] });
          if (workPaths.length) await alternate(['add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'], undefined, writableFilters,
            Buffer.from([...workPaths.map(path => ':(top,literal)' + path), ':(top,exclude,icase).oep'].join('\0') + '\0'));
          const actual = nul(await alternate(stagedNames)).sort();
          if (!actual.length) throw new HttpError(409, 'project-git-panel-nothing');
          if (actual.length !== commitFiles.length || actual.some((path, index) => path !== commitFiles[index]) ||
              await rev('HEAD') !== head || !(await git(['symbolic-ref', '-q', 'HEAD'])).equals(current)) {
            throw new HttpError(409, 'project-git-panel-staging-changed');
          }
          try { await alternate(['commit', '--no-gpg-sign', '-m', (message as string).trim()], undefined, writableFilters); }
          catch (error) {
            if (/tell me who you are|author identity unknown|unable to auto-detect email/i.test(errorOutput(error))) {
              throw new HttpError(409, 'project-git-panel-author');
            }
            throw error;
          }
          committed = true;
        });
      }
      if (!head && !committed) throw new HttpError(409, 'project-git-panel-no-commit');
      const lfs = [...trusted].some(([key, value]) => /^filter\.lfs\.(process|clean)$/.test(key) && /\bgit(?:-lfs|\s+lfs)\b/i.test(value));
      if (lfs && (await git(['lfs', 'ls-files', '--all', '--name-only'])).length) {
        await network(['lfs', 'push', destination, heads + branch], undefined, writableFilters);
      }
      await network(['push', '--porcelain', '--no-follow-tags', '--no-mirror', '--receive-pack=git-receive-pack',
        ...(!upstreamRemote ? ['--set-upstream'] : []), '--', destination, `${heads}${branch}:${remoteRef}`], undefined, writableFilters);
    } else {
      await network(['fetch', '--no-tags', '--no-recurse-submodules', '--upload-pack=git-upload-pack', '--', destination, remoteRef], undefined, writableFilters);
      if (!head) throw new HttpError(409, 'project-git-panel-no-commit');
      const fetched = await rev('FETCH_HEAD');
      await checkCheckout(fetched);
      await writeGit(['merge', '--ff-only', '--no-overwrite-ignore', fetched]);
    }
    return { committed };
  } catch (error) {
    const output = errorOutput(error);
    const kind = classify(output);
    const fault = error instanceof HttpError && error.detail.code === 'project-git-panel-index-outdated' ? error :
      signal.aborted ? new HttpError(409, 'project-git-panel-cancelled') : error instanceof HttpError ? error :
      /index\.lock/i.test(output + ' ' + (error as Error).message) ? new HttpError(409, 'project-git-panel-index-lock') :
      /(?:clean|smudge|external) filter|git-lfs.*not found/i.test(output) ? new HttpError(409, 'project-git-panel-filter') :
      /nothing (?:added|to commit)|no changes added to commit/i.test(output) ? new HttpError(409, 'project-git-panel-nothing') :
      /not possible to fast-forward|diverging branches/i.test(output) ? new HttpError(409, 'project-git-panel-diverged') :
      /would be overwritten|would be removed|local changes|unmerged files|resolve your current index/i.test(output) ?
        new HttpError(409, 'project-git-panel-blocked') :
      kind === 'auth' || /repository not found|could not read (username|password)|permission denied \(publickey\)|terminal prompts disabled/i.test(output) ?
        new HttpError(403, 'project-git-panel-auth') : kind === 'offline' ? new HttpError(502, 'project-git-offline') :
      /rejected|non-fast-forward|failed to push some refs/i.test(output) ? new HttpError(409, 'project-git-panel-rejected') :
      new HttpError(409, 'project-git-panel-failed');
    // A completed stash or commit survives a later failure. Return its outcome along with the Git error code.
    if (stashed || committed) return { stashed, committed, issue: fault.detail };
    throw fault;
  }
}
