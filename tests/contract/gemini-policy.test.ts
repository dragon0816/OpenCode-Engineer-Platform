import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { delimiter, dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { cliArgs } from '../../apps/adapter/src/runs/external-cli.ts';
import { geminiDirectRunArgs } from '../../apps/adapter/src/runs/external-direct.ts';
import { cleanGeminiRunPolicies, stageGeminiPolicy } from '../../apps/adapter/src/runs/external-gemini-policy.ts';
import { canonicalWorkspaceDirectory } from '../../apps/adapter/src/runs/workspace.ts';

function dataRoot() {
  return canonicalWorkspaceDirectory(mkdtempSync(join(process.env.OEP_DATA_DIR!, 'gemini-policy-')));
}

test('Gemini policy staging requires a shell deny and reads exclusions by option name', () => {
  const root = dataRoot();
  try {
    const policy = { root, flags: ['--policy'] as const };
    assert.throws(() => stageGeminiPolicy(['--exclude-tools', 'save_memory', 'run_shell_command'], policy, root), /shell deny/);
    const staged = stageGeminiPolicy(['--exclude-tools', 'run_shell_command,save_memory', '--other', '--model', 'synthetic-gemini'], policy, root);
    assert.deepEqual(staged.args.slice(0, 2), ['--model', 'synthetic-gemini']);
    assert.equal(staged.args.includes('--other'), false);
    assert.match(staged.args.at(-1)!, new RegExp(`run-${process.pid}-[a-z0-9]{6}`, 'i'));
    assert.match(readFileSync(join(root, staged.args.at(-1)!), 'utf8'), /toolName = \["run_shell_command","save_memory"\]/);
    staged.dispose();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('Gemini startup cleanup removes only stale OEP policy directories and skips links', () => {
  const root = dataRoot();
  try {
    const runs = join(root, 'gemini-runs');
    const outside = join(root, 'outside');
    const old = new Date(Date.now() - 10 * 60_000);
    const create = (parent: string, name: string, stale: boolean, fileName = 'tool-deny.toml') => {
      const directory = join(parent, name);
      mkdirSync(directory, { recursive: true });
      const file = join(directory, fileName);
      writeFileSync(file, 'synthetic');
      if (stale) {
        utimesSync(file, old, old);
        utimesSync(directory, old, old);
      }
      return directory;
    };
    const stale = create(runs, 'run-stale0', true);
    const recent = create(runs, 'run-recent', false);
    const live = create(runs, `run-${process.pid}-live00`, true);
    const unrelated = create(runs, 'unrelated', true);
    const unexpected = create(runs, 'run-other0', true, 'extra.txt');
    const target = create(outside, 'run-target', true);
    const linked = join(runs, 'run-linked');
    symlinkSync(target, linked, process.platform === 'win32' ? 'junction' : 'dir');
    cleanGeminiRunPolicies(root);
    assert.equal(existsSync(stale), false);
    for (const dir of [recent, live, unrelated, unexpected, linked, target]) assert.ok(existsSync(dir), dir);

    const otherRoot = join(root, 'other');
    mkdirSync(otherRoot);
    symlinkSync(outside, join(otherRoot, 'gemini-runs'), process.platform === 'win32' ? 'junction' : 'dir');
    cleanGeminiRunPolicies(otherRoot);
    assert.equal(readFileSync(join(target, 'tool-deny.toml'), 'utf8'), 'synthetic');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

function installedGeminiBundle() {
  const packageName = '@google/gemini-cli';
  const entrypoints: string[] = [];
  try {
    const manifest = createRequire(import.meta.url).resolve(packageName + '/package.json');
    entrypoints.push(join(dirname(manifest), 'bundle', 'gemini.js'));
  } catch { /* Also look in common global npm locations below. */ }
  if (process.env.APPDATA) entrypoints.push(join(process.env.APPDATA, 'npm', 'node_modules', packageName, 'bundle', 'gemini.js'));
  for (const bin of (process.env.PATH ?? '').split(delimiter).filter(Boolean)) {
    entrypoints.push(join(bin, 'node_modules', packageName, 'bundle', 'gemini.js'));
    try { entrypoints.push(realpathSync(join(bin, 'gemini'))); } catch { /* No symlinked npm binary here. */ }
  }
  for (const entrypoint of new Set(entrypoints)) {
    if (!existsSync(entrypoint)) continue;
    const source = readFileSync(entrypoint, 'utf8');
    for (const [, name] of source.matchAll(/["']\.\/(chunk-[\w-]+\.js)["']/g)) {
      const file = join(dirname(entrypoint), name);
      const chunk = readFileSync(file, 'utf8');
      const exports = chunk.slice(chunk.lastIndexOf('\nexport {'));
      if (/^\s+createPolicyEngineConfig,?$/m.test(exports) && /^\s+PolicyEngine,?$/m.test(exports)) return file;
    }
  }
}

test('installed Gemini policy engine enforces OEP denies against its own allows and YOLO', async t => {
  const bundle = installedGeminiBundle();
  if (!bundle) { t.skip('No local Gemini CLI bundle with policy engine exports'); return; }
  const root = dataRoot();
  try {
    const { createPolicyEngineConfig, PolicyEngine, ApprovalMode, Storage, debugLogger } = await import(pathToFileURL(bundle).href);
    t.mock.method(debugLogger, 'debug', () => {});
    t.mock.method(Storage, 'getSystemPoliciesDir', () => join(root, 'system-policies'));
    t.mock.method(Storage, 'getUserPoliciesDir', () => join(root, 'user-policies'));
    const flags = ['--policy', '--admin-policy'] as const;
    const tools = { allowed: ['run_shell_command', 'save_memory', 'web_fetch', 'write_file', 'replace'] };
    const defaultPolicies = join(dirname(bundle), 'policies');
    for (const proxied of [false, true]) {
      const direct = cliArgs('gemini_cli', 'run', undefined, undefined, '0.71.1');
      const args = proxied ? geminiDirectRunArgs(direct, { HTTPS_PROXY: 'http://proxy.example.test' }, root) : direct;
      const staged = stageGeminiPolicy(args, { root, flags }, root);
      try {
        const paths = flags.map(flag => [resolve(root, staged.args[staged.args.indexOf(flag) + 1])]);
        for (const mode of [ApprovalMode.AUTO_EDIT, ApprovalMode.YOLO]) {
          for (const adminPolicyPaths of [paths[1], undefined]) {
            const config = await createPolicyEngineConfig({ tools, policyPaths: paths[0], adminPolicyPaths }, mode, defaultPolicies, false);
            const engine = new PolicyEngine(config);
            const decision = async (name: string, args: Record<string, string>) => (await engine.check({ name, args })).decision;
            assert.equal(await decision('run_shell_command', { command: 'echo synthetic' }), 'deny');
            assert.equal(await decision('save_memory', { fact: 'synthetic' }), 'deny');
            assert.equal(await decision('web_fetch', { url: 'https://example.test/' }), proxied ? 'deny' : 'allow');
            for (const tool of ['write_file', 'replace']) {
              for (const file_path of ['.gemini/GEMINI.md', '/home/test/.gemini/tmp/project/MEMORY.md', 'C:\\Test\\.GEMINI\\GEMINI.md']) {
                assert.equal(await decision(tool, { file_path }), 'deny', file_path);
              }
              // Writes stay in the run's own folder (here `root`), by absolute or relative path (DECISIONS 2026-12-07).
              assert.equal(await decision(tool, { file_path: join(root, 'readme.md'), content: '.gemini/GEMINI.md' }), 'allow');
              assert.equal(await decision(tool, { file_path: join(root, 'my.gemini', 'GEMINI.md') }), 'allow');
              assert.equal(await decision(tool, { file_path: 'docs/readme.md' }), 'allow');
              assert.equal(await decision(tool, { file_path: './docs/readme.md' }), 'allow');
              assert.equal(await decision(tool, { file_path: 'a' }), 'allow');
              // Gemini drops a rule it cannot load without a word, so every spelling that leaves the folder is checked here.
              for (const file_path of ['/workspace/readme.md', root + '\\..\\readme.md', root + '\\.\\..\\x.txt', root + '\\\\x.txt',
                root + '\\x.txt.', root + '\\x.txt ', root + '\\sub.\\x.txt', root + '\\PROGRA~1\\x.txt', root + '\\x.txt:hidden',
                '\\\\?\\' + root + '\\x.txt', '..\\readme.md', '../readme.md', 'a/../../x.txt', 'C:readme.md', '@C:\\readme.md',
                '@/x.txt', '\\x.txt', 'a.\\x.txt']) {
                assert.equal(await decision(tool, { file_path }), 'deny', file_path);
              }
            }
          }
        }
      } finally { staged.dispose(); }
    }
    // With folders read in place, the secret-name read rule loads and denies only those names.
    const staged = stageGeminiPolicy(cliArgs('gemini_cli', 'run', undefined, undefined, '0.71.1'), { root, flags }, root, [root]);
    try {
      const paths = flags.map(flag => [resolve(root, staged.args[staged.args.indexOf(flag) + 1])]);
      const engine = new PolicyEngine(await createPolicyEngineConfig({ tools, policyPaths: paths[0], adminPolicyPaths: paths[1] },
        ApprovalMode.YOLO, defaultPolicies, false));
      const read = async (args: Record<string, unknown>) => (await engine.check({ name: args.paths ? 'read_many_files' : 'read_file', args })).decision;
      assert.equal(await read({ absolute_path: join(root, 'project', 'notes.txt') }), 'allow');
      for (const name of ['.env', '.git\\config', 'server.pem', 'AGENTS.md', '.mcp.json', 'secrets\\token.txt']) {
        assert.equal(await read({ absolute_path: join(root, 'project', name) }), 'deny', name);
      }
      assert.equal(await read({ paths: [join(root, 'a.txt'), join(root, '.env')] }), 'deny');
    } finally { staged.dispose(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
