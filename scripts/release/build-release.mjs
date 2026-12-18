import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { unzipSync, zipSync } from 'fflate';
import { decodeText, detect } from '../phase0/secret-scan.mjs';
import { complianceArtifacts, npmComponent, openCodeComponent, productionPackages, pythonComponents } from './compliance.mjs';
import { collectPDFAssets } from './pdf-assets.mjs';
import { bundleRuntimes } from './bundled.mjs';
import { appSdkFiles, appSdkSource } from './app-sdk.mjs';
import { bundlePythonData } from './python-data.mjs';
import { assertTarFriendly, assertTarFriendlyNames } from './zip-check.mjs';
import { bundleLlmGateway } from './llm-gateway.mjs';
import { checkReleaseBinaries } from './binary-allowlist.mjs';
import { desktopBuildTools, electronFile, electronRuntime, slimNodeModules } from './desktop.mjs';
import { upstreamBlockingHits, upstreamPackageEntry, upstreamReleaseText } from './release-scan.mjs';
import { biArtifact, frozenBi, kbSourcesArtifact, packBiPlugin, packKbSourcesPlugin, writeBiPlugin } from '../plugins/bi.mjs';
import { knowledgeArtifact, packKnowledgePlugin, pdfjsBuildFiles } from '../plugins/knowledge.mjs';
import { pdfVendorFiles } from '../plugins/application-ui.mjs';
import { buildProductDocs, docsIndexPath } from '../../apps/adapter/src/runs/product-docs.ts';
import { helpPath } from '../../apps/adapter/src/help/format.ts';
import { buildHelp } from '../help/build-help.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (path) => readFileSync(join(root, path));
const json = (value) => Buffer.from(JSON.stringify(value, null, 2) + '\n');
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const pin = JSON.parse(read('config/opencode.pin.json'));
const runtimePin = JSON.parse(read('config/runtime.pin.json'));
const ptyPackage = 'node_modules/node-pty';
const ptyBinary = runtimePin.nodePty.windowsX64.path;
const lock = JSON.parse(read('package-lock.json'));
const upstream = 'https://github.com/anomalyco/opencode';
const asset = upstream + '/releases/download/' + pin.tag + '/' + pin.windowsX64.asset;
const spec = 'https://raw.githubusercontent.com/anomalyco/opencode/' + pin.commit + '/' + pin.openapi.path;
const npm = process.env.npm_execpath;
const guideImages = new Set([
  'docs/validation/gui/conversation-light-wide.png',
  'docs/validation/gui/composer-drop-hint-zh-TW-narrow.png',
  'docs/validation/gui/owner-round2-channel-setup-zh-TW-wide-light.png',
  'docs/validation/bi-plugin/zh-TW-1.png',
  'docs/validation/bi-plugin/zh-TW-3.png',
]);
const exact = new Set([
  'LICENSE', 'package.json', 'package-lock.json',
  'config/opencode.pin.json', 'config/opencode.example.jsonc', 'config/project-preview.json', 'config/issue-report.json', 'config/connectors.json',
  'config/company-workflows.synthetic-chipset-map.json', 'config/company-workflows.synthetic-sales-orders.json',
  'docs/design/COMPANY_WORKFLOWS_LIVE_TEST.md',
  'scripts/phase0/probe-http.ts', 'scripts/phase0/probe-listeners.ts', 'scripts/phase0/probe-redaction.ts',
  'scripts/phase0/secret-scan.mjs',
  'workers/plugins/bootstrap.py', 'workers/workflows/runner.py', 'workers/workflows/run_python.py', 'workers/workflows/check_change.py',
  'workers/workflows/card_signatures.py', 'scripts/windows/business-card-chart.ps1',
  'workers/workflows/ncc_plan.py', 'workers/workflows/ncc_document.py', 'workers/workflows/ncc_rules.py',
  'scripts/knowledge/migrate.ts', 'scripts/knowledge/verify-aep-bi.py',
  'tests/oracles/verify_xlsx.py', 'tests/oracles/requirements.txt', 'tests/fixtures/d08/oracle.json',
  'tests/fixtures/knowledge/gold.ts', 'tests/fixtures/knowledge/gold.v1.json', 'tests/fixtures/knowledge/gold.v2.json',
  'workers/office/xlsx_to_text.py', 'workers/files/windows_write.py', 'workers/files/windows_probe.py', 'docs/OPERATIONS.md', 'docs/validation/p2-windows-web.md', 'workers/office/reference_extractors.py', 'workers/files/windows_reference.py', 'workers/bi/worker.py',
  'workers/files/windows_project.py', 'workers/files/walk_sources.py', 'scripts/windows/project-folder-acl.ps1',
  'workers/python/sandbox_runner.py', 'workers/python/terminal_runner.py', 'workers/python/oep_logkit/__init__.py', 'workers/python/oep_logkit/text.py',
  'workers/python/office.py', 'scripts/windows/office-capabilities.ps1',
  'workers/office/pptx_layout.py', 'workers/office/sheet_view.py', 'scripts/windows/office-preview.ps1',
  'workers/python/oep_logkit/tables.py', 'workers/python/oep_logkit/outputs.py', 'workers/python/oep_ocr/__init__.py', 'workers/builder/static_check.py',
  'scripts/plugins/package.d.mts',
  'workers/searxng/launcher.py', 'workers/searxng/shim/pwd.py', 'workers/searxng/settings.yml',
  'workers/python/oep_gateway_run.py', 'workers/python/oep_gateway/__init__.py', 'workers/python/oep_gateway/cli.py',
  'workers/python/oep_gateway/config.py', 'workers/python/oep_gateway/control.py', 'workers/python/oep_gateway/launcher.py',
  'workers/python/oep_gateway/patch.py', 'workers/python/oep_gateway/secrets_file.py', 'workers/python/oep_gateway/state.py',
  'workers/python/oep_gateway/token_refresh.py', 'workers/python/oep_gateway/negotiate.py',
  'workers/python/oep_gateway/system_proxy.py',
  'workers/python/oep_gateway/refresh-token.ps1', 'workers/python/oep_gateway/register-logon.ps1',
  'scripts/plugins/bi.mjs', 'scripts/plugins/package.mjs',
  'docs/guides/OEP_Colleague_Guide.md', 'docs/guides/OEP_Quick_Start.md', 'docs/releases/1.0.1-preview.md',
]);

function verified(bytes, expected) {
  if (!(bytes instanceof Uint8Array) || sha256(bytes) !== expected) throw new Error('固定檔案的 SHA-256 不符。');
  return bytes;
}

async function download(url, expected) {
  const cache = process.env.OEP_RELEASE_CACHE || join(root, 'dist', '.cache');
  const target = join(cache, expected);
  try { return verified(readFileSync(target), expected); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const response = await fetch(url, { signal: AbortSignal.timeout(180_000) });
  if (!response.ok) throw new Error('官方檔案下載失敗，HTTP ' + response.status + '。');
  const bytes = verified(new Uint8Array(await response.arrayBuffer()), expected);
  mkdirSync(cache, { recursive: true });
  const scratch = mkdtempSync(join(cache, 'download-'));
  try {
    const staging = join(scratch, 'asset');
    writeFileSync(staging, bytes);
    renameSync(staging, target);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
  return bytes;
}

function collectPackage(files, scratch, path) {
  for (const entry of readdirSync(join(scratch, path), { withFileTypes: true })) {
    const name = path + '/' + entry.name;
    if (entry.isDirectory()) collectPackage(files, scratch, name);
    else if (entry.isFile()) files[name] = readFileSync(join(scratch, name));
    else throw new Error('套件包含不支援的檔案類型。');
  }
}

function collectProductionPackage(files, scratch, path) {
  if (path === ptyPackage) {
    // Keep the system ConPTY binding and its JavaScript loader, without WinPTY, debug symbols or other platforms.
    const runtime = {};
    collectPackage(runtime, scratch, path + '/lib');
    Object.assign(files, Object.fromEntries(Object.entries(runtime).filter(([name]) =>
      name.endsWith('.js') && !name.endsWith('.test.js'))));
    files[ptyBinary] = verified(readFileSync(join(scratch, ptyBinary)), runtimePin.nodePty.windowsX64.sha256);
  } else if (path !== 'node_modules/node-addon-api') {
    collectPackage(files, scratch, path);
    return;
  }
  const license = path === ptyPackage ? 'LICENSE' : 'LICENSE.md';
  for (const name of [license, 'package.json']) files[path + '/' + name] = readFileSync(join(scratch, path, name));
}

// One license component per upstream project of the vendored default Skills, derived from their reviewed manifest.
function vendoredSkillComponents(files, skillRoot) {
  const text = (path) => Buffer.from(files[path]).toString('utf8');
  const vendored = JSON.parse(text(skillRoot + 'third-party-skills.json'));
  return Object.entries(vendored.sources).map(([key, { repo, commit, license }]) => {
    const skills = vendored.skills.filter((skill) => skill.source === key);
    const attachments = vendored.attachments.filter((item) => item.source === key);
    const plain = skills.find((skill) => skill.license === license);
    const licensePath = plain ? skillRoot + plain.name + '/LICENSE' : skillRoot + attachments[0].skill + '/references/SUPERPOWERS-LICENSE';
    const bundled = [...skills.map(({ name }) => name), ...attachments.map(({ skill }) => skill + ' references')];
    return { name: repo + ' Skills', version: commit, type: 'library', license, purl: 'pkg:github/' + repo + '@' + commit,
      source: 'https://github.com/' + repo + '/tree/' + commit, text: 'Bundled as OEP default Skills: ' + bundled.join(', ') + '\n\n' + text(licensePath) };
  });
}

// The frozen BI Knowledge package carries the pdf.js it was built with; its record names those entries' digests, so a
// later pdfjs-dist update does not change how the frozen copy is scanned (DECISIONS 2026-12-16).
const frozenPdfDigests = Object.fromEntries(Object.entries(frozenBi.upstreamEntries).map(([path, digest]) => [path.split('/').at(-1), digest]));

function scan(files, currentPdfDigests) {
  const names = ['OEP_LITELLM_BASE_URL', 'OEP_LITELLM_API_KEY', 'OEP_LITELLM_TEST_API_KEY',
    'OEP_TELEGRAM_MAIN_BOT_TOKEN', 'OEP_TELEGRAM_BI_BOT_TOKEN', 'OEP_TELEGRAM_ALLOWED_USER_ID'];
  const known = new Set();
  for (const name of names) {
    if (process.env[name]) known.add(process.env[name]);
    if (process.platform === 'win32') {
      const value = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        "[Environment]::GetEnvironmentVariable('" + name + "','User')"], { encoding: 'utf8' }).trim();
      if (value) known.add(value);
    }
  }
  const secrets = [...known];
  for (const [path, bytes] of Object.entries(files)) {
    const pdfDigests = path === biArtifact || path.startsWith('plugins/bi-knowledge/') ? frozenPdfDigests : currentPdfDigests;
    if (path === ptyBinary || /\.(exe|dll|pyd|cat|zip|pak|bin|dat|whl)$/i.test(path) && (path.startsWith('vendor/') || electronFile(path))) {
      // Pinned binary payloads are checked for exact local secret bytes.
      if (secrets.some((secret) => ['utf8', 'utf16le'].some((encoding) =>
        Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).includes(Buffer.from(secret, encoding))))) {
        throw new Error('發行檔案含有本機憑證。');
      }
    } else if (detect(path, secrets).length) {
      throw new Error('發行路徑未通過敏感資料掃描。');
    } else if (path === biArtifact || path === kbSourcesArtifact || path === knowledgeArtifact) {
      // The first-party Applications are read entry by entry: their own files with the full rules, the pdf.js they
      // carry unchanged under payload/ui/vendor/ with the upstream policy (release-scan.mjs).
      for (const [entry, data] of Object.entries(unzipSync(bytes))) {
        if (detect(entry, secrets).length) throw new Error('發行路徑未通過敏感資料掃描。');
        scanText(path + ' → ' + entry, data, secrets, upstreamPackageEntry(entry, data, pdfDigests));
      }
    } else scanText(path, bytes, secrets, upstreamReleaseText(path, bytes, pdfDigests));
  }
}

function scanText(label, bytes, secrets, upstream) {
  const hits = detect(decodeText(bytes), secrets);
  const blocked = upstream ? hits.filter((hit) => upstreamBlockingHits.includes(hit)) : hits;
  if (blocked.length) throw new Error('發行內容未通過敏感資料掃描：' + label + ' (' + blocked.join(', ') + ')');
}

async function main() {
  const args = process.argv.slice(2);
  // The desktop flavor carries the bundled runtimes except Node.js, plus Electron as OEP.exe.
  const desktop = args.includes('--desktop');
  const bundled = desktop || args.includes('--bundled');
  const variant = desktop ? 'desktop' : bundled ? 'bundled' : undefined;
  const [version = JSON.parse(read('package.json')).version, output = join(root, 'dist')] =
    args.filter((arg) => arg !== '--bundled' && arg !== '--desktop');
  if (!/^\d+\.\d+\.\d+$/.test(version) || !npm) throw new Error('請使用 npm run build:release，並指定三段數字版本。');
  const scratch = mkdtempSync(join(tmpdir(), 'oep-package-'));
  try {
    const files = Object.create(null);
    const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0');
    for (const path of tracked.filter((name) => exact.has(name) ||
      /^(apps|packages|scripts\/windows|plugins\/(?:bi-knowledge|kb-sources|knowledge))\//.test(name) && !/\.test\.[^/]+$/.test(name) &&
        // The Knowledge app's own Python tests run in its build (npm run test:app:knowledge) and are not shipped.
        !name.startsWith('plugins/knowledge/tests/') &&
        !name.startsWith('apps/desktop/') && !name.startsWith('apps/kb-server/') &&
        !name.startsWith(appSdkSource + 'bin/') && !name.startsWith(appSdkSource + 'templates/') ||
      /^docs\/validation\/(gui|bi-plugin)\//.test(name) && guideImages.has(name))) {
      if (!lstatSync(join(root, path)).isFile()) throw new Error('發行來源必須是一般檔案。');
      files[path] = read(path);
    }
    if (bundled) files['Install OEP.cmd'] = read('scripts/release/Install OEP.cmd');
    // The Application SDK, its templates and the oep-app command (DECISIONS 2026-12-09). Its templates and command ship
    // only under sdk/, not a second time under apps/app-sdk/.
    Object.assign(files, await appSdkFiles(version));
    const bi = await packBiPlugin();
    for (const [path, bytes] of bi.payload) {
      if (path.startsWith('payload/')) files['plugins/bi-knowledge/' + path] = bytes;
    }
    files[biArtifact] = bi.bytes;
    const multiSource = await packKbSourcesPlugin();
    for (const [path, bytes] of multiSource.payload) {
      if (path.startsWith('payload/')) files['plugins/kb-sources/' + path] = bytes;
    }
    files[kbSourcesArtifact] = multiSource.bytes;
    // The Knowledge pipeline Application (oep.knowledge, design KNOWLEDGE_PIPELINE_APP §6.5), beside the frozen apps.
    const knowledge = await packKnowledgePlugin();
    for (const [path, bytes] of knowledge.payload) {
      if (path.startsWith('payload/')) files['plugins/knowledge/' + path] = bytes;
    }
    files[knowledgeArtifact] = knowledge.bytes;
    for (const path of ['package.json', 'package-lock.json']) writeFileSync(join(scratch, path), files[path]);
    execFileSync(process.execPath, [npm, 'ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'],
      { cwd: scratch, stdio: 'ignore' });

    const components = [];
    for (const [path, entry] of productionPackages(lock)) {
      collectProductionPackage(files, scratch, path);
      const component = npmComponent(path, entry, files, pin);
      if (path === ptyPackage) {
        if (component.version !== runtimePin.nodePty.version) throw new Error('Review the pinned node-pty binding.');
        component.binarySha256 = runtimePin.nodePty.windowsX64.sha256;
      }
      components.push(component);
    }
    components.push(...collectPDFAssets(files, lock));
    for (const [name, license] of [['highlight.js', 'highlight'], ['@xterm/xterm', 'xterm'], ['@xterm/addon-fit', 'xterm-fit']]) {
      const path = 'node_modules/' + name;
      components.push(npmComponent(path, lock.packages[path], {
        [path + '/package.json']: read(path + '/package.json'),
        [path + '/LICENSE']: files['apps/web/vendor/' + license + '.LICENSE'],
      }, pin));
    }
    const [archive, openapi] = await Promise.all([download(asset, pin.windowsX64.sha256), download(spec, pin.openapi.sha256)]);
    files['vendor/opencode/opencode.exe'] = verified(unzipSync(archive, { filter: ({ name }) => name === 'opencode.exe' })['opencode.exe'],
      pin.windowsX64.binarySha256);
    files['vendor/opencode/openapi.json'] = openapi;
    components.push(openCodeComponent({ name: 'OpenCode', version: pin.tag, source: asset, license: 'MIT',
      sha256: pin.windowsX64.sha256, binarySha256: pin.windowsX64.binarySha256,
      openapi: { source: spec, sha256: pin.openapi.sha256 } }, pin));
    const hermesRevision = '861d0c0ca0813073f3944d4aff88818980beff2a';
    const skillRoot = 'apps/adapter/default-skills/';
    const skillLicenses = Object.keys(files).filter((path) => path.startsWith(skillRoot + 'hermes-') && path.endsWith('/LICENSE')).sort();
    components.push({ name: 'AEP Hermes Skill Pack', version: hermesRevision, type: 'library', license: 'MIT',
      purl: 'pkg:github/dragon0816/agentic-engineering-platform@' + hermesRevision,
      source: 'https://github.com/dragon0816/agentic-engineering-platform/tree/' + hermesRevision + '/packages/hermes-skill-pack',
      text: [skillRoot + 'NOTICE.md', ...skillLicenses].map((path) => Buffer.from(files[path]).toString('utf8')).join('\n\n') });
    components.push(...vendoredSkillComponents(files, skillRoot));
    const wheels = pythonComponents(read('tests/oracles/requirements.txt').toString('utf8'));
    components.push(...wheels);
    if (bundled) {
      components.push(...await bundleRuntimes(files, runtimePin, wheels, download, read, { node: !desktop }));
      components.push(...await bundlePythonData(files, runtimePin.pythonData, wheels, download, runtimePin.searxng?.wheels));
    }
    // The desktop setup installs the built-in LLM gateway offline from these wheels when no gateway is found.
    if (desktop) components.push(...await bundleLlmGateway(files, runtimePin.llmGateway, download, components));
    if (desktop) {
      components.push(...await electronRuntime(files, runtimePin, download, version));
      // License texts were captured above; the code is replaced by tree-shaken bundles.
      await slimNodeModules(files, productionPackages(lock).map(([path]) => path).filter(path => path !== ptyPackage));
      components.push(...desktopBuildTools(lock, runtimePin));
    }
    Object.assign(files, complianceArtifacts(components));

    const manifestPath = 'config/release.manifest.json';
    const corpusCommit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
    files[docsIndexPath] = json(buildProductDocs(root, version, corpusCommit));
    files[helpPath] = Buffer.from(JSON.stringify(buildHelp(version)) + '\n');
    files[manifestPath] = json({ format: 1, version, platform: 'windows-x64', ...(variant ? { variant } : {}),
      ...(/^1\.0\.\d+$/.test(version) ? { channel: 'colleague-preview' } : {}),
      documentation: { path: docsIndexPath, sha256: sha256(files[docsIndexPath]), corpusCommit },
      components: components.map(({ text, ...component }) => component),
      files: Object.keys(files).sort().map((path) => ({ path, size: files[path].byteLength, sha256: sha256(files[path]) })) });
    assertTarFriendlyNames(Object.keys(files));
    const zip = zipSync(Object.fromEntries(Object.keys(files).sort().map((path) =>
      [path, files[path]])), { level: 0, mtime: new Date(2000, 0, 1) });
    const shipped = unzipSync(zip);
    // pdf.js in the Application packages is read with the upstream policy only if it is byte for byte the copy built
    // from node_modules/pdfjs-dist.
    // The Knowledge Application carries pdfjs-dist's build files themselves (payload/ui/vendor/pdfjs/, review B3).
    const pdfDigests = Object.fromEntries(Object.entries({ ...await pdfVendorFiles(), ...pdfjsBuildFiles() }).map(([name, bytes]) => [name, sha256(bytes)]));
    scan(shipped, pdfDigests);
    // Every program and library in the archive must be a third party's, from a pinned download. OEP ships none of its own.
    const binaries = checkReleaseBinaries(shipped, { ptyBinary });
    mkdirSync(resolve(output), { recursive: true });
    const filename = 'OEP-' + version + '-windows-x64' + (variant ? '-' + variant : '') + '.zip';
    writeFileSync(resolve(output, filename), zip);
    // Setup extracts with Windows tar first; check the written archive lists cleanly with it.
    assertTarFriendly(resolve(output, filename), Object.keys(files));
    writeBiPlugin(output, bi.bytes);
    writeBiPlugin(output, multiSource.bytes, kbSourcesArtifact);
    writeBiPlugin(output, knowledge.bytes, knowledgeArtifact);
    const sums = readdirSync(resolve(output)).filter((name) => /^OEP-\d+\.\d+\.\d+-windows-x64(?:-bundled|-desktop)?\.zip$/.test(name))
      .sort().map((name) => sha256(name === filename ? zip : readFileSync(resolve(output, name))) + '  ' + name + '\n');
    writeFileSync(resolve(output, 'SHA256SUMS'), sums.join(''));
    console.log(filename + ' SHA-256 ' + sha256(zip) + '。敏感資料掃描通過。');
    console.log('執行檔與程式庫 ' + binaries.total + ' 個，全部在允許清單內：' + binaries.summary + '。');
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

try {
  await main();
} catch (error) {
  // Suppress tool diagnostics that may include configuration or signed redirect URLs.
  if (process.env.OEP_RELEASE_DEBUG) console.error(error);
  console.error(error.constructor === Error && /^[\u4e00-\u9fff]/.test(error.message)
    ? error.message : '發行建置失敗。請檢查官方下載來源、套件鎖定檔與輸出目錄。');
  process.exitCode = 1;
}
