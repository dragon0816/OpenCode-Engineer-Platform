// Adapted from AEP release_package/{choices,planning,preview,local_dry_run,apply_isolated,release_yaml,versions,status}.py.
import { compare, valid } from 'semver';
import { parseDocument, stringify } from 'yaml';
import { badCompanyInput, record, rows, string, type CompanyConnectors, type RecordValue } from './company-connectors.ts';

const sources = [
  { input: 'test_plans', kind: 'testPlans', folder: 'testplans', suffix: /\.json$/i },
  { input: 'configurations', kind: 'configurations', folder: 'configurations', suffix: /\.ya?ml$/i },
  { input: 'overlays', kind: 'overlays', folder: 'overlay', suffix: /./ },
] as const;
const segment = /^[\da-z][\da-z_.-]{0,95}$/i;
const reserved = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i;
function filename(value: unknown) {
  const name = string(value, 96);
  if (!segment.test(name) || name.endsWith('.') || reserved.test(name)) throw badCompanyInput();
  return name;
}
const label = (value: unknown) => filename(string(value, 96).trim().replace(/\s+/g, '-'));
const packageName = (value: unknown) => filename(value).toLowerCase();

function releaseVersion(value: unknown) {
  const supplied = string(value, 24);
  if (!/^\d{1,2}\.\d{1,2}\.\d{1,2}$/.test(supplied) ||
      supplied.split('.').some(part => Number(part) > 15 || String(Number(part)) !== part)) throw badCompanyInput();
  return supplied;
}

export function nextReleaseVersion(current?: string) {
  if (current === undefined) return '0.0.1';
  const parts = releaseVersion(current).split('.').map(Number);
  const next = parts[0] * 256 + parts[1] * 16 + parts[2] + 1;
  if (next >= 4096) throw badCompanyInput();
  return [Math.floor(next / 256), Math.floor(next / 16) % 16, next % 16].join('.');
}

function versionList(value: unknown) {
  return [...new Set(rows(value ?? [], 200, item => string(item, 80)).filter(item => valid(item) && !item.includes('-'))
    .map(item => valid(item)!))].sort((first, second) => compare(second, first));
}

function cmpOptions(value: unknown) {
  return [...new Set(rows(value, 100, item => filename(item)))];
}

function packageVersion(value: unknown, published: string[], fallback: unknown) {
  const picked = value ? string(value, 80).replace(/^v/i, '') : published[0] ?? fallback;
  if (typeof picked !== 'string' || !/^[0-9]+(?:\.[0-9]+){1,3}(?:(?:a|b|rc|\.post|\.dev)[0-9]+)?$/i.test(picked)) throw badCompanyInput();
  return picked;
}

export async function releaseChoices(connectors: CompanyConnectors, profile: string, chipset: unknown, signal: AbortSignal) {
  const values = record(await connectors.read('release.versions', profile, {
    ...(chipset ? { chipset: packageName(chipset) } : {}),
  }, signal));
  return Object.fromEntries(Object.entries({ cmpKtOption: cmpOptions(values.cmpOptions), chipsetVersion: versionList(values.chipsetVersions),
    generalTestcaseVersion: versionList(values.testcaseVersions) }).map(([name, versions]) =>
    [name, versions.slice(0, 100).map(value => ({ value, label: value }))]));
}

export async function prepareRelease(connectors: CompanyConnectors, profile: string, input: RecordValue, signal: AbortSignal) {
  const customer = label(input.companyName);
  const chipset = packageName(input.chipsetId);
  const branch = customer + '_' + chipset;
  if (branch.length > 160 || /\.\.|\.lock(?:_|$)/i.test(branch)) throw badCompanyInput();
  const cmpOption = filename(input.cmpKtOption);
  const snapshot = record(await connectors.read('release.snapshot', profile, { ...input, branch, chipset }, signal));
  if (!cmpOptions(snapshot.cmpOptions).includes(cmpOption)) throw badCompanyInput();
  const requested = releaseAssets(snapshot.assets);
  const revision = string(snapshot.revision, 256);
  if (!revision) throw badCompanyInput();
  const prior = string(snapshot.releaseYaml ?? '', 16_000);
  const doc = parseDocument(prior, { uniqueKeys: true });
  if (doc.errors.length) throw badCompanyInput();
  const previous = doc.get('VERSION');
  if (prior.trim() && previous === undefined) throw badCompanyInput();
  const release = nextReleaseVersion(previous === undefined ? undefined : string(previous, 24));
  const chipsetVersion = packageVersion(input.chipsetVersion, versionList(snapshot.chipsetVersions), snapshot.readinessVersion);
  const testcaseVersion = packageVersion(input.generalTestcaseVersion, versionList(snapshot.testcaseVersions), undefined);
  const chipsetPackage = packageName(snapshot.chipsetPackage);
  const testcasePackage = packageName(snapshot.testcasePackage);
  const files = rows(snapshot.files ?? [], 75, raw => {
    const file = record(raw);
    const destination = string(file.destination, 160);
    const sha256 = string(file.sha256, 64);
    if (!/^[a-f\d]{64}$/.test(sha256)) throw badCompanyInput();
    return { destination, sha256 };
  });
  if (files.length !== requested.length || new Set(files.map(file => file.destination)).size !== files.length ||
      requested.some(file => !files.some(item => item.destination === file.destination))) throw badCompanyInput();
  const include = rows(snapshot.include, 20, item => string(item, 200));
  if (!include.length || include.some(item => /^(?:[./\\])|\.\.|[:\\]/.test(item))) throw badCompanyInput();
  const releaseYaml = stringify({
    CMP_KT_OPTION: cmpOption, VERSION: release, OS: string(snapshot.os ?? 'win', 16), PY: string(snapshot.python ?? '3.13', 16),
    ARCH: string(snapshot.arch ?? '64', 8), INCLUDE: include, SOURCE: false, CYTHON: false, DOCS: false,
    NOTES: '', NAME: branch, CUSTOMER_NAME: customer, SUFFIX: '', KT_OPTION: chipset,
  });
  const requirements = [`${chipsetPackage}==${chipsetVersion}`, `${testcasePackage}==${testcaseVersion}`].join('\n') + '\n';
  const summary = { branch, previousVersion: previous ?? null, releaseVersion: release, chipsetVersion, testcaseVersion,
    files: ['release.yaml', 'requirements.txt', ...requested.map(file => file.destination)], isolated: snapshot.isolated === true, checkout: string(snapshot.checkout, 2048), baseCommit: string(snapshot.baseCommit, 64) };
  return { summary, review: { ...summary, releaseYaml, requirements, inputFiles: files },
    mutation: { revision, branch, releaseYaml, requirements,
      files: requested.map(file => ({ ...file, sha256: files.find(item => item.destination === file.destination)!.sha256 })) },
    complete: true };
}



export function releaseAssets(value: unknown) {
  const assets = record(value ?? {});
  const requested = sources.flatMap(({ input: key, kind, folder, suffix }) =>
    rows(assets[key] ?? [], 25, value => {
      const name = filename(value);
      if (!suffix.test(name)) throw badCompanyInput();
      return { kind, name, destination: folder + '/' + name };
    }));
  if (new Set(requested.map(({ destination }) => destination.toLowerCase())).size !== requested.length) throw badCompanyInput();
  return requested;
}
