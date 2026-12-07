import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { delimiter, dirname, join, resolve, win32 } from 'node:path';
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

// Where Gemini 0.71 writes a file_path (from the review probe): resolveDefensiveToolPath strips NULs and may strip a
// leading `@`, the path is resolved against the folder, then resolveToRealPath percent-decodes and resolves it again.
function geminiTarget(cwd: string, filePath: string) {
  let path = filePath.replace(/\0/g, '');
  if (!existsSync(win32.resolve(cwd, path)) && path.startsWith('@') && path.length > 1) path = path.substring(1).replace(/^[\\/]+/, '');
  let target = win32.resolve(cwd, path);
  try { if (target.startsWith('file://')) target = new URL(target).pathname; target = decodeURIComponent(target); } catch { /* As Gemini. */ }
  return win32.resolve(target);
}
const insideFolder = (folder: string, path: string) => path.toLowerCase().startsWith(folder.toLowerCase() + '\\');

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
              const allowed = [join(root, 'readme.md'), join(root, 'my.gemini', 'GEMINI.md'), 'docs/readme.md', './docs/readme.md', 'a',
                'README.md', 'sub/x.txt'];
              for (const file_path of allowed) assert.equal(await decision(tool, { file_path }), 'allow', file_path);
              // Path rules read the path only: the content or replaced text may hold URLs, `~`, `%`, `..` or a final dot.
              for (const text of ['See https://example.test/a//b.', 'home ~ folder', '50%2E done', '..\\up', 'C:\\x:y']) {
                const args: Record<string, string> = tool === 'write_file' ? { file_path: join(root, 'readme.md'), content: text }
                  : { file_path: join(root, 'readme.md'), old_string: text, new_string: text };
                assert.equal(await decision(tool, args), 'allow', text);
              }
              // Gemini drops a rule it cannot load without a word, so every spelling that leaves the folder is checked here,
              // including the review probe's percent-encoded, Unicode and device spellings (N1).
              const leaving = ['/workspace/readme.md', root + '\\..\\readme.md', root + '\\.\\..\\x.txt', root + '\\\\x.txt',
                root + '\\x.txt.', root + '\\x.txt ', root + '\\sub.\\x.txt', root + '\\PROGRA~1\\x.txt', root + '\\x.txt:hidden',
                '\\\\?\\' + root + '\\x.txt', '..\\readme.md', '../readme.md', 'a/../../x.txt', 'a\\..\\..\\x', 'a/..', '...\\x',
                'C:readme.md', '@C:\\readme.md', '@/x.txt', '\\x.txt', 'a.\\x.txt', '~\\x', 'a~1\\x',
                'a%2F..%2F..%2Fproject%2Fx.txt', 'a%5C..%5C..%5Cproject%5Cx.txt', '%2E%2E%2Fproject%2Fx.txt',
                'x%2F%2E%2E%2F%2E%2E%2Fproject%2Fx', '%43%3A%5CWindows%5Cx', 'ab%3Ax', root + '\\a%2F..%2F..%2Fx.txt',
                '\\\\server\\share\\x', 'file:///C:/x'];
              for (const file_path of leaving) assert.equal(await decision(tool, { file_path }), 'deny', file_path);
              // Whatever else the policy allows, Gemini writes it inside the run's folder.
              for (const file_path of [...allowed, ...leaving, '\uFF0E\uFF0E\\x', '\u2025\\x', '\u00A0\\x.txt', 'a\u0000\\..\\..\\x',
                'a\u0000/../x', '@sub/x', '.gemini/x', ' \\x.txt', ' /x.txt']) {
                if (await decision(tool, { file_path }) === 'allow') assert.ok(insideFolder(root, geminiTarget(root, file_path)), file_path);
              }
            }
          }
        }
      } finally { staged.dispose(); }
    }
    // With folders read in place: replace takes absolute paths in the run's folder only, because it looks a relative path
    // up in every workspace folder, the project's too (N2); and the secret-name read rule loads and denies only those names.
    const work = join(root, 'work');
    const project = join(root, 'project');
    mkdirSync(work);
    const staged = stageGeminiPolicy(cliArgs('gemini_cli', 'run', undefined, undefined, '0.71.1'), { root, flags }, work, [project]);
    try {
      const paths = flags.map(flag => [resolve(work, staged.args[staged.args.indexOf(flag) + 1])]);
      const engine = new PolicyEngine(await createPolicyEngineConfig({ tools, policyPaths: paths[0], adminPolicyPaths: paths[1] },
        ApprovalMode.YOLO, defaultPolicies, false));
      const decision = async (name: string, args: Record<string, unknown>) => (await engine.check({ name, args })).decision;
      const edit = { old_string: 'synthetic', new_string: 'edited' };
      assert.equal(await decision('replace', { file_path: join(work, 'src', 'app.ts'), ...edit }), 'allow');
      for (const file_path of ['src/app.ts', './src/app.ts', 'app.ts', join(project, 'src', 'app.ts')]) {
        assert.equal(await decision('replace', { file_path, ...edit }), 'deny', file_path);
      }
      assert.equal(await decision('write_file', { file_path: 'src/app.ts', content: 'synthetic' }), 'allow');
      assert.equal(await decision('write_file', { file_path: join(project, 'src', 'app.ts'), content: 'synthetic' }), 'deny');
      const read = (args: Record<string, unknown>) => decision(args.include ? 'read_many_files' : 'read_file', args);
      assert.equal(await read({ file_path: join(project, 'notes.txt') }), 'allow');
      assert.equal(await read({ file_path: join(project, '50% plan.txt') }), 'allow');
      assert.equal(await read({ file_path: join(project, 'sub', 'notes.txt'), start_line: 2, end_line: 9 }), 'allow');
      // Secret names, percent escapes, 8.3 short names and NTFS streams (third review m1).
      for (const name of ['.env', '.git\\config', 'server.pem', 'AGENTS.md', '.mcp.json', 'secrets\\token.txt', '%2Eenv', '%2egit\\config',
        'sub%5C.env', '.env::$DATA', '.env:secret', 'ENV~1', 'GIT~1\\config', 'notes.txt::$DATA', '.env ', '.env.', '.git .\\config',
        'AGENTS.md ', 'server.pem.', '.mcp.json ']) {
        assert.equal(await read({ file_path: join(project, name) }), 'deny', name);
      }
      assert.equal(await read({ include: [join(project, 'a.txt')] }), 'allow');
      assert.equal(await read({ include: [join(project, 'a.txt'), join(project, '.env')] }), 'deny');
      assert.equal(await read({ include: [join(project, '%2Eenv')] }), 'deny');
      assert.equal(await read({ include: [project + '/**/.env'] }), 'deny');
      assert.equal(await read({ include: ['**/*.md'], exclude: ['ENV~1'] }), 'deny');
      // The search tools name files too; grep_search's pattern is only the text it looks for.
      const grep = (args: Record<string, unknown>) => decision('grep_search', args);
      assert.equal(await grep({ pattern: 'TODO: .env ~ 50%2E', dir_path: project }), 'allow');
      assert.equal(await grep({ pattern: 'TODO', dir_path: project, include_pattern: '*.ts' }), 'allow');
      for (const args of [{ include_pattern: '.env' }, { include_pattern: '**/.env' }, { include_pattern: '*.pem' }, { include_pattern: 'ENV~1' },
        { include_pattern: '%2Eenv' }, { dir_path: join(project, '.git') }, { dir_path: project + '\\.env::$DATA' }]) {
        assert.equal(await grep({ pattern: '.', dir_path: project, ...args }), 'deny', JSON.stringify(args));
      }
      assert.equal(await decision('glob', { pattern: '**/*.ts', dir_path: project }), 'allow');
      for (const pattern of ['**/.env', '.git/**', '**/*.key', 'ENV~1', '%2Eenv']) {
        assert.equal(await decision('glob', { pattern, dir_path: project }), 'deny', pattern);
      }
    } finally { staged.dispose(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
