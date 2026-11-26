import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { companyConnectorError, companyStale, hash, readCompanyProfile, record, rows, string,
  type CompanyConnectors, type CompanyOperation, type CompanyWrite, type RecordValue } from './company-connectors.ts';
import { gitObjectId, inspectCheckout, runCompanyGit, type CompanyGit } from './company-git.ts';
import { releaseAssets } from './company-release.ts';
import { canonicalWorkspaceDirectory, checkDirectory, openWorkspaceFile, scopedPath } from './workspace.ts';

const maxFile = 8 * 1024 * 1024;
const isolation = 'OEP_RELEASE_ISOLATED_V1';
const rootMarker = 'oep-release-isolated.txt';
const checkoutMarker = 'oep-release-checkout.txt';
const packageReceipt = 'oep-release-package.json';
const digest = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
const releaseOperation = (operation: CompanyOperation) => operation.startsWith('release.');
const samePath = (a: string, b: string) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
const portable = (path: string) => path.replaceAll('\\', '/');

function folder(value: unknown) {
  const path = string(value, 2048);
  if (!isAbsolute(path)) throw companyConnectorError();
  return canonicalWorkspaceDirectory(path);
}

function configuredPath(value: unknown, allowed: string) {
  const path = folder(value);
  if (!samePath(path, allowed)) throw companyConnectorError();
  return path;
}

function under(root: string, child: string) {
  const path = portable(relative(root, child));
  return !!path && !isAbsolute(path) && path !== '..' && !path.startsWith('../');
}

function branchName(value: unknown) {
  const branch = string(value, 160);
  if (!/^[a-z\d][a-z\d_.-]*_[a-z\d_.-]+$/i.test(branch) || branch.includes('..') ||
      branch.endsWith('.') || /\.lock$/i.test(branch)) throw companyConnectorError();
  return branch;
}

function confirmMarker(root: string, name: string) {
  checkDirectory(root, true);
  if (openWorkspaceFile(root, name, 64, undefined, true).data.toString('utf8').trim() !== isolation) throw companyConnectorError();
}

function validateRemote(value: unknown) {
  const url = string(value, 2048);
  const parsed = URL.parse(url);
  if (!parsed || !['https:', 'ssh:'].includes(parsed.protocol) || !parsed.hostname || parsed.pathname === '/' ||
      parsed.password || parsed.protocol === 'https:' && parsed.username || parsed.search || parsed.hash ||
      /[\s\u0000-\u001f]/u.test(url)) throw companyConnectorError();
  return url;
}

function validateFile(name: string) {
  if (!/^(?:release\.yaml|requirements\.txt|(?:testplans|configurations|overlay)\/[a-z\d][a-z\d_.-]{0,95})$/i.test(name)) {
    throw companyConnectorError();
  }
  return name;
}

function publishFile(root: string, name: string, data: Buffer) {
  const destination = scopedPath(root, name);
  const parent = dirname(destination);
  if (!existsSync(parent)) mkdirSync(parent);
  checkDirectory(parent, true);
  if (existsSync(destination)) openWorkspaceFile(root, name, maxFile, undefined, true);
  const temporary = join(parent, 'oep-stage-' + randomUUID());
  try {
    writeFileSync(temporary, data, { flag: 'wx' });
    renameSync(temporary, destination);
  } finally { rmSync(temporary, { force: true }); }
}

function manifestFiles(inbox: string, assets: ReturnType<typeof releaseAssets>) {
  let total = 0;
  return assets.map(asset => {
    const { data } = openWorkspaceFile(inbox, asset.name, maxFile, undefined, true);
    total += data.byteLength;
    if (total > 32 * 1024 * 1024) throw companyConnectorError();
    return { destination: validateFile(asset.destination), sha256: digest(data), data };
  });
}

const digests = (files: { destination: string; sha256: string }[]) =>
  files.map(({ destination, sha256 }) => ({ destination, sha256 }));

export class CompanyReleaseFiles implements CompanyConnectors {
  private readonly root: string;
  private readonly remote: CompanyConnectors;
  private readonly git: CompanyGit;
  private readonly busy = new Set<string>();

  constructor(root: string, remote: CompanyConnectors, git: CompanyGit = runCompanyGit) {
    this.root = root;
    this.remote = remote;
    this.git = git;
  }

  private settings(profile: string, operation: CompanyOperation) {
    const local = readCompanyProfile(this.root, profile)['release.files'];
    if (local === undefined) return;
    const config = record(local);
    if (operation === 'release.versions') return { config };
    const inbox = folder(config.inbox);
    const previewCheckout = folder(config.previewCheckout);
    const isolate = operation !== 'release.snapshot' || config.allowedRoot !== undefined;
    const allowedRoot = isolate ? folder(config.allowedRoot) : undefined;
    const workRoot = isolate ? folder(config.workRoot) : undefined;
    const repoUrl = isolate ? validateRemote(config.repoUrl) : undefined;
    if (allowedRoot && workRoot && (!under(allowedRoot, workRoot) || under(allowedRoot, inbox) ||
      under(inbox, allowedRoot) || under(allowedRoot, previewCheckout) || under(previewCheckout, allowedRoot) ||
      samePath(inbox, allowedRoot) || samePath(previewCheckout, allowedRoot))) throw companyConnectorError();
    if (samePath(inbox, previewCheckout) || under(inbox, previewCheckout) || under(previewCheckout, inbox)) throw companyConnectorError();
    return { config, inbox, previewCheckout, allowedRoot, workRoot, repoUrl };
  }

  identity(profile: string, operation: CompanyOperation) {
    const local = releaseOperation(operation) && this.settings(profile, operation);
    if (!local && operation !== 'release.versions' && releaseOperation(operation)) throw companyConnectorError();
    return local ? hash(local) : this.remote.identity(profile, operation);
  }

  private versions(config: RecordValue, chipset: unknown) {
    const packages = record(config.packages);
    const found = typeof chipset === 'string' && Object.hasOwn(packages, chipset) ? record(packages[chipset]) : {};
    return { cmpOptions: config.cmpOptions, chipsetPackage: found.name, chipsetVersions: found.versions, readinessVersion: found.readinessVersion,
      testcasePackage: config.testcasePackage, testcaseVersions: config.testcaseVersions };
  }

  private location(local: NonNullable<ReturnType<CompanyReleaseFiles['settings']>>, input: RecordValue, writing: boolean) {
    const { inbox, previewCheckout, allowedRoot, workRoot, repoUrl } = local;
    if (!inbox || !previewCheckout) throw companyConnectorError();
    configuredPath(input.inbox_path, inbox);
    const branch = branchName(input.branch);
    if (input.stage === 'releasePreview' && !writing) {
      return { branch, checkout: configuredPath(input.checkout_path, previewCheckout), isolated: false, prepare: false };
    }
    if (!allowedRoot || !workRoot || !repoUrl) throw companyConnectorError();
    configuredPath(input.allowed_root, allowedRoot);
    const checkout = scopedPath(workRoot, branch);
    const prepare = input.stage === 'releasePrepare';
    if (input.stage === 'releaseApply') configuredPath(input.checkout_path, checkout);
    else {
      configuredPath(input.work_root, workRoot);
      if (input.release_repo_url !== repoUrl) throw companyConnectorError();
    }
    if (writing) confirmMarker(allowedRoot, rootMarker);
    return { branch, checkout, isolated: true, prepare, repoUrl, workRoot };
  }

  private async snapshot(local: NonNullable<ReturnType<CompanyReleaseFiles['settings']>>, input: RecordValue, signal: AbortSignal) {
    const location = this.location(local, input, false);
    const { checkout, prepare, branch } = location;
    if (prepare && existsSync(checkout)) throw companyStale();
    const source = prepare ? local.previewCheckout! : checkout;
    const state = await inspectCheckout(this.git, source, signal);
    if ((prepare || location.isolated) && state.status || !prepare && location.isolated && state.branch !== branch) throw companyStale();
    const releaseYaml = openWorkspaceFile(source, 'release.yaml', 16_000, undefined, true).data;
    const files = digests(manifestFiles(local.inbox!, releaseAssets(local.config.assets)));
    return { location, state, releaseYaml, files, revision: hash([state.head, state.status, digest(releaseYaml), files]) };
  }

  private async verifyRemote(checkout: string, url: string, signal: AbortSignal) {
    for (const args of [[], ['--push']]) {
      const value = await this.git(checkout, ['remote', 'get-url', ...args, '--all', 'origin'], signal);
      if (value.trim() !== url) throw companyStale();
    }
  }

  private async packageState(checkout: string, branch: string, repoUrl: string, signal: AbortSignal) {
    const metadata = join(checkout, '.git');
    confirmMarker(metadata, checkoutMarker);
    const state = await inspectCheckout(this.git, checkout, signal);
    if (state.branch !== branch) throw companyStale();
    await this.verifyRemote(checkout, repoUrl, signal);
    const receipt = record(JSON.parse(openWorkspaceFile(metadata, packageReceipt, 32_000, undefined, true).data.toString('utf8')));
    const files = rows(receipt.files, 77, raw => {
      const item = record(raw);
      const destination = validateFile(string(item.destination, 160));
      const { data } = openWorkspaceFile(checkout, destination, maxFile, undefined, true);
      if (digest(data) !== item.sha256) throw companyStale();
      return { destination, sha256: item.sha256 };
    });
    const changed = rows(receipt.changedFiles, 77, name => validateFile(string(name, 160)));
    const fingerprint = hash([branch, receipt.baseCommit, files, changed]);
    if (receipt.branch !== branch || receipt.fingerprint !== fingerprint || !changed.length) throw companyStale();
    return { ...state, baseCommit: receipt.baseCommit, fingerprint, files, changedFiles: changed, committed: receipt.commit };
  }

  private async inspectRelease(local: NonNullable<ReturnType<CompanyReleaseFiles['settings']>>, input: RecordValue, signal: AbortSignal) {
    const { checkout, branch, repoUrl } = this.location(local, input, true);
    const state = await this.packageState(checkout, branch, repoUrl!, signal);
    if (input.stage === 'releaseCommit') {
      if (state.fingerprint !== input.fingerprint || state.committed || state.head !== state.baseCommit ||
        hash(state.changedFiles) !== hash(state.changed)) throw companyStale();
    } else if (gitObjectId(string(input.commit, 64)) !== state.head || state.committed !== state.head || state.status) {
      throw companyStale();
    }
    return { branch, checkout, head: state.head, repoUrl, fingerprint: state.fingerprint, changedFiles: state.changedFiles };
  }

  async read(operation: Exclude<CompanyOperation, CompanyWrite>, profile: string, input: RecordValue, signal: AbortSignal) {
    if (!releaseOperation(operation)) return this.remote.read(operation, profile, input, signal);
    try {
      const local = this.settings(profile, operation);
      if (operation === 'release.versions') return local ? this.versions(local.config, input.chipset) :
        await this.remote.read(operation, profile, input, signal);
      if (!local) throw companyConnectorError();
      if (operation === 'release.inspect-commit' || operation === 'release.inspect-push') return await this.inspectRelease(local, input, signal);
      const snapshot = await this.snapshot(local, input, signal);
      const config = local.config;
      return { ...this.versions(config, input.chipset), isolated: snapshot.location.isolated, revision: snapshot.revision,
        releaseYaml: new TextDecoder('utf-8', { fatal: true }).decode(snapshot.releaseYaml), files: snapshot.files,
        assets: config.assets, include: config.include, os: config.os, python: config.python, arch: config.arch,
        checkout: snapshot.location.checkout, baseCommit: snapshot.state.head };
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof Error && 'detail' in error) throw error;
      throw companyConnectorError();
    }
  }

  async apply(operation: CompanyWrite, profile: string, input: RecordValue, runId: string, signal: AbortSignal) {
    if (!releaseOperation(operation)) return this.remote.apply(operation, profile, input, runId, signal);
    let lock: string | undefined;
    try {
      const local = this.settings(profile, operation);
      if (!local || input.connector !== hash(local)) throw companyStale();
      const request = record(input.request);
      const { branch, checkout, prepare, repoUrl, workRoot } = this.location(local, request, true);
      const key = process.platform === 'win32' ? checkout.toLowerCase() : checkout;
      if (this.busy.has(key)) throw companyStale();
      this.busy.add(key);
      lock = key;
      const git = (args: string[]) => this.git(checkout, args, signal);
      if (operation === 'release.commit' || operation === 'release.push') {
        const verified = await this.inspectRelease(local, request, signal);
        if (hash(verified) !== input.revision) throw companyStale();
        if (operation === 'release.push') {
          await git(['push', '--no-force', '--no-follow-tags', '--recurse-submodules=no', 'origin', verified.head + ':refs/heads/' + branch]);
          return { applied: true, receipt: 'release-push-' + runId, commit: verified.head };
        }
        await git(['add', '--', ...verified.changedFiles]);
        const staged = await git(['diff', '--cached', '--name-only', '-z', '--no-renames']);
        if (hash(staged.split('\0').filter(Boolean).sort()) !== hash(verified.changedFiles) ||
          hash(await this.inspectRelease(local, request, signal)) !== input.revision) throw companyStale();
        await git(['commit', '-m', 'Prepare release package for ' + branch]);
        const state = await inspectCheckout(this.git, checkout, signal);
        const parent = (await git(['rev-parse', '--verify', 'HEAD^'])).trim();
        const committedFiles = await git(['diff-tree', '--no-commit-id', '--no-renames', '--name-only', '-z', '-r', 'HEAD']);
        if (state.status || state.branch !== branch || parent !== verified.head ||
          hash(committedFiles.split('\0').filter(Boolean).sort()) !== hash(verified.changedFiles)) throw companyStale();
        const metadata = join(checkout, '.git');
        const saved = record(JSON.parse(openWorkspaceFile(metadata, packageReceipt, 32_000, undefined, true).data.toString('utf8')));
        publishFile(metadata, packageReceipt, Buffer.from(JSON.stringify({ ...saved, commit: state.head })));
        return { applied: true, receipt: 'release-commit-' + runId, commit: state.head };
      }
      if (operation !== (prepare ? 'release.prepare' : 'release.apply')) throw companyConnectorError();
      const snapshot = await this.snapshot(local, request, signal);
      if (input.revision !== snapshot.revision) throw companyStale();
      const assets = manifestFiles(local.inbox!, releaseAssets(local.config.assets));
      if (hash(digests(assets)) !== hash(snapshot.files)) throw companyStale();
      if (prepare) {
        checkDirectory(workRoot!, true);
        mkdirSync(checkout);
        await this.git(workRoot!, ['clone', '--template=', '--no-recurse-submodules', '--', repoUrl!, portable(checkout)], signal);
        const state = await inspectCheckout(this.git, checkout, signal);
        const template = openWorkspaceFile(checkout, 'release.yaml', 16_000, undefined, true).data;
        if (state.head !== snapshot.state.head || state.status || digest(template) !== digest(snapshot.releaseYaml)) throw companyStale();
        await git(['switch', '-c', branch]);
        writeFileSync(join(checkout, '.git', checkoutMarker), isolation, { flag: 'wx' });
      } else {
        confirmMarker(join(checkout, '.git'), checkoutMarker);
      }
      await this.verifyRemote(checkout, repoUrl!, signal);
      const destinationFiles = [{ destination: 'release.yaml', data: Buffer.from(string(input.releaseYaml, 16_000)) },
        { destination: 'requirements.txt', data: Buffer.from(string(input.requirements, 1000)) }, ...assets];
      for (const { destination, data } of destinationFiles) {
        signal.throwIfAborted();
        publishFile(checkout, destination, data);
      }
      const state = await inspectCheckout(this.git, checkout, signal);
      const files = destinationFiles.map(({ destination, data }) => ({ destination, sha256: digest(data) }));
      if (state.branch !== branch || state.head !== snapshot.state.head ||
        state.changed.some(path => !files.some(item => item.destination === path))) throw companyStale();
      const tracked = (await git(['ls-files', '-z', '--', ...files.map(file => file.destination)])).split('\0');
      if (files.some(file => !state.changed.includes(file.destination) && !tracked.includes(file.destination))) throw companyStale();
      const fingerprint = hash([branch, state.head, files, state.changed]);
      const saved = { branch, baseCommit: state.head, files, fingerprint, changedFiles: state.changed };
      publishFile(join(checkout, '.git'), packageReceipt, Buffer.from(JSON.stringify(saved)));
      return { applied: true, receipt: 'release-' + runId, checkout, branch, fingerprint, changedFiles: state.changed };
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof Error && 'detail' in error) throw error;
      throw companyConnectorError();
    } finally { if (lock) this.busy.delete(lock); }
  }
}
