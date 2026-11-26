import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { companyStale, hash, type CompanyConnectors, type CompanyOperation, type CompanyWrite,
  type RecordValue } from '../../../apps/adapter/src/runs/company-connectors.ts';
import type { CompanyGit } from '../../../apps/adapter/src/runs/company-git.ts';
import { CompanyOffice } from '../../../apps/adapter/src/runs/company-office.ts';
import { CompanyReleaseFiles } from '../../../apps/adapter/src/runs/company-release-files.ts';
import { convertWorkbook } from '../../../apps/adapter/src/runs/attachments.ts';
import { workbook } from '../../../apps/adapter/src/runs/workbook.ts';

const issue = { key: 'SYN-17', summary: 'Synthetic receiver repaired', company: 'Example account', assignee: 'Synthetic operator',
  status: 'In Progress', instruments: ['Synthetic receiver'],
  comments: [{ created: '2026-01-06T12:00:00Z', body: { type: 'doc', content: [
    { type: 'paragraph', content: [{ type: 'text', text: 'Completed: confirmed calibration' }] },
  ] } }] };
const sales = { opp_id: 'SYN-700', project_name: 'Synthetic radio prototype', brand: 'Example brand', mfg: 'Example manufacturer',
  chipset_models: 'SYNTH-42 / TBD', end_products: 'synthetic-radio', purpose: 'Prototype', units: 7, priority: 'high', status: 'active' };

export class SyntheticCompanyConnectors implements CompanyConnectors {
  readonly writes: { operation: CompanyWrite; input: RecordValue; runId: string }[] = [];
  readonly reads: CompanyOperation[] = [];
  defaultWeek = false;
  workbookRevision = 'weekly-revision-1';
  settingsVersion = 1;
  capped = false;
  salesFile?: string;

  identity(profile: string, operation: CompanyOperation) {
    assert.equal(profile, 'synthetic');
    return hash([profile, operation, this.settingsVersion]);
  }

  async read(operation: Exclude<CompanyOperation, CompanyWrite>, profile: string, input: RecordValue, signal: AbortSignal) {
    signal.throwIfAborted();
    this.identity(profile, operation);
    this.reads.push(operation);
    switch (operation) {
      case 'weekly.issues':
        if (!this.defaultWeek) assert.deepEqual([input.since, input.until], ['2026-01-05', '2026-01-11']);
        return { capped: this.capped, items: [issue, { ...issue, key: 'SYN-18', comments: [] }] };
      case 'weekly.repository-issues':
        assert.equal(input.github_repo, 'sample/repository');
        return { capped: this.capped, items: [{ ...issue, status: 'open', updated: '2026-01-07T12:00:00Z',
          url: 'https://git.example.invalid/sample/repository/issues/17',
          comments: [{ created: '2026-01-06T12:00:00Z', body: 'Completed: confirmed calibration' }] }] };
      case 'weekly.workbook':
        return { revision: this.workbookRevision, sheet: 'Weekly scratch', seedSheet: '2026_01W', rows: [] };
      case 'chipset.snapshot': {
        assert.ok(this.salesFile);
        const [title, header, ...data] = (await convertWorkbook(readFileSync(this.salesFile))).toString('utf8').trim().split(/\r?\n/u);
        assert.equal(title, 'Sheet,Sales');
        const headings = header.split(',').slice(1);
        const sheet = data.map(row => Object.fromEntries(row.split(',').slice(1).map((cell, index) => [headings[index], cell])));
        return { revision: 'sales-revision-1', targetSheet: 'Readiness', sheet: 'Sales scratch', capped: this.capped,
          rows: sheet, previous: [{ ...sales, purpose: 'Evaluation' }],
          existing: [{ chipset: 'SX42', technology: 'Radio', status: 'In progress', watch: { units: 3 } }] };
      }
      default: throw new Error('Unexpected connector read ' + operation);
    }
  }

  async apply(operation: CompanyWrite, profile: string, input: RecordValue, runId: string, signal: AbortSignal) {
    signal.throwIfAborted();
    assert.equal(input.connector, this.identity(profile, operation));
    if (operation === 'weekly.apply' && input.revision !== this.workbookRevision) throw companyStale();
    assert.ok(!this.writes.some(write => write.runId === runId && write.operation === operation));
    this.writes.push({ operation, input, runId });
    return { applied: true, receipt: 'synthetic-' + operation };
  }
}

export function syntheticCompanyFiles(root: string, fake: SyntheticCompanyConnectors) {
  mkdirSync(join(root, 'company-workflows'));
  copyFileSync('config/company-workflows.synthetic-chipset-map.json', join(root, 'company-workflows', 'synthetic.chipset-map.json'));
  fake.salesFile = join(root, 'synthetic-sales.xlsx');
  writeFileSync(fake.salesFile, workbook([{ name: 'Sales', rows: [
    Object.keys(sales), Object.values(sales), Object.values({ ...sales, opp_id: 'SYN-701', status: 'lost' }),
  ] }]));
  const inbox = join(root, 'inbox');
  const template = join(root, 'template');
  const allowedRoot = join(root, 'release-isolated');
  const workRoot = join(allowedRoot, 'work');
  const applyCheckout = join(workRoot, 'Isolated_sx42');
  const repoUrl = 'https://git.example.invalid/test/package.git';
  for (const folder of [inbox, template, allowedRoot, workRoot, applyCheckout]) mkdirSync(folder);
  writeFileSync(join(inbox, 'synthetic.json'), '{"case":"synthetic"}');
  writeFileSync(join(inbox, 'synthetic.yaml'), 'test: synthetic\n');
  writeFileSync(join(allowedRoot, 'oep-release-isolated.txt'), 'OEP_RELEASE_ISOLATED_V1\n');
  const tip = 'a'.repeat(40);
  const commitId = 'b'.repeat(40);
  const baseline = { 'release.yaml': 'VERSION: 0.0.15\n' };
  const checkouts = new Map<string, { branch: string; head: string; files: Record<string, string>; staged: string[]; committed?: string[] }>();
  const calls: string[][] = [];
  const addCheckout = (folder: string, branch: string, isolated = false) => {
    mkdirSync(join(folder, '.git'));
    writeFileSync(join(folder, 'release.yaml'), baseline['release.yaml']);
    checkouts.set(resolve(folder), { branch, head: tip, files: baseline, staged: [] });
    if (isolated) writeFileSync(join(folder, '.git', 'oep-release-checkout.txt'), 'OEP_RELEASE_ISOLATED_V1');
  };
  addCheckout(template, 'synthetic-base');
  addCheckout(applyCheckout, 'Isolated_sx42', true);
  const git: CompanyGit = async (folder, args, signal) => {
    signal.throwIfAborted();
    calls.push(args);
    if (args[0] === 'clone') {
      assert.equal(args.at(-2), repoUrl);
      addCheckout(resolve(args.at(-1)!), 'synthetic-base');
      return '';
    }
    const state = checkouts.get(resolve(folder));
    assert.ok(state, 'fake checkout exists');
    const paths = ['release.yaml', 'requirements.txt', 'testplans/synthetic.json', 'configurations/synthetic.yaml', 'noise.txt'];
    const files = Object.fromEntries(paths.filter(name => existsSync(join(folder, name)))
      .map(name => [name, readFileSync(join(folder, name), 'utf8')]));
    const changed = paths.filter(name => state.files[name] !== files[name]);
    const nul = (values: string[]) => values.map(value => value + '\0').join('');
    switch (args[0]) {
      case 'rev-parse':
        if (args.includes('HEAD^')) return tip + '\n';
        return (args.includes('--show-toplevel') ? folder : args.includes('--abbrev-ref') ? state.branch : state.head) + '\n';
      case 'status': return nul(changed.map(name => (state.staged.includes(name) ? 'M  ' : '?? ') + name));
      case 'switch': state.branch = args[2]; return '';
      case 'remote': return repoUrl + '\n';
      case 'ls-files': return nul(Object.keys(state.files));
      case 'add': state.staged = args.slice(2); return '';
      case 'diff': return nul(state.staged);
      case 'diff-tree': return nul(state.committed ?? []);
      case 'commit': state.head = commitId; state.files = files; state.committed = state.staged; state.staged = []; return '';
      case 'push': return '';
      default: throw new Error('Unexpected Git command ' + args[0]);
    }
  };
  const salesOutput = join(root, 'sales-output');
  const salesBackup = join(root, 'sales-backup');
  for (const folder of [salesOutput, salesBackup]) {
    mkdirSync(folder);
    writeFileSync(join(folder, 'oep-office-isolated.txt'), 'OEP_OFFICE_ISOLATED_V1');
  }
  const salesOffice = { workbook: fake.salesFile, sheet: 'Sales scratch', targetSheet: 'Readiness', baselineSheet: 'Baseline',
    sources: [{ workbook: fake.salesFile, sheet: 'Sales', columns: { project_name: 'project_name', chipset_models: 'chipset_models' } }],
    allowApply: true, output: salesOutput, backup: salesBackup };
  writeFileSync(join(root, 'company-workflows.json'), JSON.stringify({ synthetic: {
    'chipset.office': salesOffice, 'release.files': {
    inbox, previewCheckout: template, allowedRoot, workRoot, repoUrl, cmpOptions: ['SYN-CMP'],
    assets: { test_plans: ['synthetic.json'], configurations: ['synthetic.yaml'] },
    include: ['testplans/**/*', 'configurations/**/*'], packages: { sx42: { name: 'synthetic-chipset', versions: ['1.1.0', '1.2.0'] } },
    testcasePackage: 'synthetic-testcase', testcaseVersions: ['2.3.0', '2.4.0'],
  } } }));
  const office = new CompanyOffice(root, fake, async (operation, config, input, signal, runId) => {
    assert.equal(config.workbook, fake.salesFile);
    assert.equal(config.sheet, salesOffice.sheet);
    assert.equal(config.targetSheet, salesOffice.targetSheet);
    assert.deepEqual(config.sources, salesOffice.sources);
    if (operation === 'chipset.snapshot') {
      assert.equal(config.backup, undefined);
      return fake.read(operation, 'synthetic', input, signal);
    }
    assert.equal(operation, 'chipset.apply');
    assert.equal(config.backup, salesBackup);
    assert.equal(config.output, salesOutput);
    assert.ok(runId);
    return fake.apply(operation, 'synthetic', { ...input, connector: fake.identity('synthetic', operation) }, runId, signal);
  });
  return { connectors: new CompanyReleaseFiles(root, office, git), inbox, template, workRoot, allowedRoot, repoUrl, applyCheckout, calls, commitId };
}
