// Git source for plugins (外掛, PROPOSAL_APPLICATIONS_AND_PLUGINS D.1): a shallow fetch of one commit with the isolated
// knowledge-base Git runner. No hooks, credential helpers, filters, submodules or symlinks; nothing in the repository runs.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { GitError, GitRunner, localGitRemote, remoteLocation } from '../knowledge-git/git.ts';
import { AgentPluginError, invalidPlugin, pluginLimits } from './files.ts';

const refPattern = /^(?!-)(?!.*\.\.)(?!.*\/\/)[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;
const commitPattern = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

export type GitSource = { url: string; ref?: string };

/**
 * A network path given as a local repository: `\\server\share`, `//server/share`, a device path (`\\?\`, `\\.\`) or a
 * file URL that names a host. Git would open SMB to that host and Windows would send the owner's NTLM credentials, so
 * these are refused like the MCP paths the preview never looks up. Local drive paths and `file:///C:/…` stay allowed.
 */
function networkPath(location: string) {
  if (/^[\\/]{2}/.test(location)) return true;
  if (!/^file:/i.test(location)) return false;
  const path = location.slice('file://'.length);
  return !path.startsWith('/') || /^\/[\\/]/.test(path) || /%(?:2f|5c)/i.test(path);
}

/** Accepts an HTTPS URL without credentials, or an absolute local or file:// repository path, and an optional branch, tag or commit. */
export function gitSource(url: unknown, ref: unknown): GitSource {
  const location = remoteLocation(url);
  if (!location || networkPath(location)) {
    throw new AgentPluginError('invalid', 'Git URL must be an HTTPS address without a user name or password, or a local repository path ' +
      'on this computer (not a network path such as \\\\server\\share or file://server/share)');
  }
  if (ref !== undefined && ref !== '' && (typeof ref !== 'string' || !refPattern.test(ref.trim()))) {
    throw new AgentPluginError('invalid', 'Git branch, tag or commit is not valid');
  }
  return { url: location, ...(typeof ref === 'string' && ref.trim() && { ref: ref.trim() }) };
}

function failure(error: unknown): never {
  if (error instanceof GitError) {
    if (error.reason === 'git-missing') throw new AgentPluginError('git-missing');
    throw new AgentPluginError('source-unavailable', `Git ${error.reason}`);
  }
  throw error;
}

export class PluginGit {
  private readonly runner: GitRunner;
  constructor(stateRoot: string, executable?: string) {
    this.runner = new GitRunner(join(stateRoot, 'git-state'), { executable, timeoutMs: 120_000 });
  }

  /** Fetches one commit of the source into the empty folder `target` and checks it out. Returns the commit. */
  async fetch({ url, ref }: GitSource, target: string, signal?: AbortSignal) {
    gitSource(url, ref);
    const options = { localTransport: localGitRemote(url), unattended: true, signal };
    try {
      mkdirSync(target, { recursive: true });
      await this.runner.run(['init', '-q', '--', target], options);
      await this.runner.run(['-C', target, 'fetch', '-q', '--depth', '1', '--no-tags', '--no-recurse-submodules', '--', url,
        ref ?? 'HEAD'], options);
      const commit = await this.runner.text(['-C', target, 'rev-parse', '--verify', 'FETCH_HEAD^{commit}'], options);
      await this.checkSize(target, commit, options);
      await this.runner.run(['-C', target, '-c', 'core.symlinks=false', 'checkout', '-q', '--detach', commit], options);
      return commit;
    } catch (error) { return failure(error); }
  }

  /**
   * Refuses a commit with more files or bytes than a plugin may have (B.3) before it is checked out, so a huge repository
   * never reaches the disk as a working tree. Sizes come from the tree (`git ls-tree -r -l`), not from the files.
   */
  private async checkSize(target: string, commit: string, options: { localTransport: boolean; unattended: boolean; signal?: AbortSignal }) {
    const listing = await this.runner.run(['-C', target, 'ls-tree', '-r', '-l', '-z', '--full-tree', commit], options);
    let files = 0;
    let bytes = 0;
    for (const record of listing.toString('utf8').split('\0')) {
      const match = /^\d+ blob [0-9a-f]+ +(\d+)\t/.exec(record);
      if (!match) continue;
      files++;
      bytes += Number(match[1]);
    }
    if (files > pluginLimits.files) throw invalidPlugin(`The plugin has more than ${pluginLimits.files} files (Git commit ${commit.slice(0, 12)})`);
    if (bytes > pluginLimits.totalBytes) {
      throw invalidPlugin(`The plugin is larger than ${pluginLimits.totalBytes / 1024 / 1024} MiB (Git commit ${commit.slice(0, 12)})`);
    }
  }

  /** The commit the source currently points to, for the update check. A pinned commit never changes. */
  async remoteCommit({ url, ref }: GitSource, signal?: AbortSignal) {
    // Stored sources are checked again before the update checks reach them.
    gitSource(url, ref);
    if (ref && commitPattern.test(ref)) return ref;
    try {
      const output = await this.runner.text(['ls-remote', '--', url, ref ?? 'HEAD'],
        { localTransport: localGitRemote(url), unattended: true, signal });
      const lines = output.split('\n').map(line => line.split('\t'));
      const match = lines.find(([, name]) => name === (ref ? `refs/heads/${ref}` : 'HEAD')) ??
        lines.find(([, name]) => name === `refs/tags/${ref}^{}`) ?? lines.find(([, name]) => name === `refs/tags/${ref}`) ?? lines[0];
      if (!match?.[0] || !commitPattern.test(match[0])) throw new AgentPluginError('source-unavailable', 'Git reference not found');
      return match[0];
    } catch (error) { return failure(error); }
  }
}
