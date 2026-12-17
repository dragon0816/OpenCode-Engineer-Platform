import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, posix } from 'node:path';
import { test } from 'node:test';
import { unzipSync } from 'fflate';
import { biArtifact, kbSourcesArtifact } from '../plugins/bi.mjs';
import { knowledgeArtifact } from '../plugins/knowledge.mjs';
import { compatibleWith, verifyPackage } from '../../apps/adapter/src/plugins/package.ts';

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

test('兩次建置的 ZIP 完全相同，且清單涵蓋每個發行檔案', () => {
  // The desktop flavor carries the bundled runtimes except Node.js, plus Electron as OEP.exe.
  const desktop = process.env.OEP_TEST_DESKTOP === '1';
  const bundled = desktop || process.env.OEP_TEST_BUNDLED === '1';
  const variant = desktop ? 'desktop' : bundled ? 'bundled' : '';
  const releaseVersion = process.env.OEP_TEST_RELEASE_VERSION ?? '0.0.0';
  const scratch = mkdtempSync(join(tmpdir(), 'oep-determinism-'));
  const filename = 'OEP-' + releaseVersion + '-windows-x64' + (variant ? '-' + variant : '') + '.zip';
  try {
    const archives = ['first', 'second'].map((folder) => {
      const output = join(scratch, folder);
      execFileSync(process.execPath, ['scripts/release/build-release.mjs', releaseVersion, output, ...(variant ? ['--' + variant] : [])], { stdio: 'inherit' });
      const archive = readFileSync(join(output, filename));
      assert.equal(readFileSync(join(output, 'SHA256SUMS'), 'utf8'), sha256(archive) + '  ' + filename + '\n');
      const files = unzipSync(archive);
      for (const artifact of [biArtifact, kbSourcesArtifact, knowledgeArtifact]) {
        assert.deepEqual(Buffer.from(files[artifact]), readFileSync(join(output, artifact)));
      }
      return archive;
    });
    assert.equal(sha256(archives[0]), sha256(archives[1]));
    const files = unzipSync(archives[0]);
    const { nodePty } = JSON.parse(readFileSync('config/runtime.pin.json', 'utf8'));
    assert.equal(sha256(files[nodePty.windowsX64.path]), nodePty.windowsX64.sha256);
    assert.ok(!Object.keys(files).some(path => path.startsWith('node_modules/node-pty/prebuilds/') && path !== nodePty.windowsX64.path));
    const terminalComponents = JSON.parse(Buffer.from(files['sbom.cdx.json']).toString('utf8')).components;
    for (const purl of ['pkg:npm/node-pty@1.1.0', 'pkg:npm/%40xterm/xterm@6.0.0', 'pkg:npm/%40xterm/addon-fit@0.11.0']) {
      assert.ok(terminalComponents.some(item => item.purl === purl), purl);
    }
    assert.deepEqual(Buffer.from(files['apps/web/vendor/terminal-emulator.js']), readFileSync('apps/web/vendor/terminal-emulator.js'));
    assert.ok(files['workers/bi/worker.py']?.length);
    const plugin = verifyPackage(Buffer.from(files[biArtifact]));
    assert.equal(plugin.manifest.id, 'oep.bi-knowledge');
    assert.equal(compatibleWith(releaseVersion, plugin.manifest.oepCompatibility), true);
    assert.equal(plugin.payload.has('manifest.sig'), false);
    for (const [path, data] of plugin.payload) {
      if (path.startsWith('payload/')) assert.deepEqual(Buffer.from(files['plugins/bi-knowledge/' + path]), data);
    }
    const multiSource = verifyPackage(Buffer.from(files[kbSourcesArtifact]));
    assert.equal(multiSource.manifest.id, 'oep.kb-sources');
    // Knowledge-Base 1.2.x carries its own builder page and needs the 1.0.60 frame host (design §8.1).
    assert.equal(compatibleWith('1.0.60', multiSource.manifest.oepCompatibility), true);
    assert.equal(compatibleWith('1.0.59', multiSource.manifest.oepCompatibility), false);
    for (const [path, data] of multiSource.payload) {
      if (path.startsWith('payload/')) assert.deepEqual(Buffer.from(files['plugins/kb-sources/' + path]), data);
    }
    // The Knowledge pipeline Application ships beside the frozen apps and installs only on OEP 1.0.66 and later.
    const knowledge = verifyPackage(Buffer.from(files[knowledgeArtifact]));
    assert.equal(knowledge.manifest.id, 'oep.knowledge');
    assert.equal(compatibleWith('1.0.66', knowledge.manifest.oepCompatibility), true);
    assert.equal(compatibleWith('1.0.65', knowledge.manifest.oepCompatibility), false);
    assert.equal(compatibleWith(releaseVersion, knowledge.manifest.oepCompatibility), true);
    for (const [path, data] of knowledge.payload) {
      if (path.startsWith('payload/')) assert.deepEqual(Buffer.from(files['plugins/knowledge/' + path]), data);
    }
    assert.ok(!Object.keys(files).some(path => path.startsWith('plugins/knowledge/tests/')));
    assert.match(Buffer.from(files['THIRD_PARTY_LICENSES.md']).toString('utf8'), /pypdf 6\.21\.4/);
    assert.match(Buffer.from(files['NOTICE']).toString('utf8'), /pypdfium2 5\.15\.2/);
    assert.ok(JSON.parse(Buffer.from(files['sbom.cdx.json'])).components.some(({ purl }) => purl === 'pkg:pypi/pypdfium2@5.15.2'));
    assert.ok(files['scripts/windows/bi-ocr.ps1']?.length);
    const releaseDocs = ['docs/guides/OEP_Colleague_Guide.md', 'docs/guides/OEP_Quick_Start.md', 'docs/releases/1.0.1-preview.md'];
    for (const path of [
      'apps/adapter/migrations/013_model_notes.sql', 'apps/adapter/migrations/014_capabilities.sql',
      'apps/adapter/migrations/015_workflow_runs.sql', 'workers/workflows/runner.py', 'workers/workflows/run_python.py',
      'workers/workflows/check_change.py',
      'apps/adapter/migrations/016_workflow_forms.sql', 'apps/web/src/workflow-form.js',
      'apps/adapter/migrations/017_share_installations.sql', 'apps/web/src/share-platform.js', 'scripts/phase0/secret-scan.mjs',
      'apps/adapter/migrations/018_business_cards.sql', 'apps/adapter/default-skills/business-cards/SKILL.md',
      'apps/adapter/migrations/019_capability_revisions.sql', 'apps/adapter/migrations/020_cursor_agent.sql', 'apps/web/src/skill-details.js',
      'apps/adapter/migrations/024_external_helper_limits.sql', 'apps/adapter/migrations/025_workbook_capability.sql',
      'apps/adapter/migrations/026_project_settings.sql', 'apps/adapter/migrations/027_plugin_intake.sql',
      'apps/adapter/migrations/028_plugin_events.sql', 'apps/adapter/migrations/029_scheduled_tasks.sql',
      'apps/adapter/migrations/030_kb_git.sql', 'apps/adapter/migrations/031_project_repo_host.sql',
      'apps/adapter/migrations/035_host_grants.sql', 'apps/web/src/host-grants.js',
      'workers/python/office.py', 'scripts/windows/office-capabilities.ps1',
      'workers/office/pptx_layout.py', 'workers/office/sheet_view.py', 'scripts/windows/office-preview.ps1',
      'apps/adapter/migrations/036_terminal_project_changes.sql', 'workers/python/terminal_runner.py',
      'workers/python/oep_ocr/__init__.py',
      'workers/workflows/card_signatures.py', 'scripts/windows/business-card-chart.ps1',
      'workers/workflows/ncc_plan.py', 'workers/workflows/ncc_document.py', 'workers/workflows/ncc_rules.py',
      'apps/web/src/capabilities.js', 'apps/web/src/capability-cards.js',
      'scripts/windows/Get-OEPMcpFingerprint.ps1', 'scripts/windows/custom-mcp-bridge.mjs',
      'apps/adapter/default-skills/sde-weekly-report/SKILL.md', 'apps/adapter/src/runs/company-workflows.ts',
      'apps/adapter/src/runs/company-weekly-mail.ts',
      'scripts/windows/company-workflows-office.ps1', 'config/company-workflows.synthetic-chipset-map.json',
      'config/company-workflows.synthetic-sales-orders.json',
      'docs/design/COMPANY_WORKFLOWS_LIVE_TEST.md',
      'scripts/windows/oep_job.py', 'scripts/windows/runtime-job.py', 'scripts/windows/plugin-job.py',
      'scripts/windows/system-proxy-helper.py', 'scripts/windows/oep_credentials.py',
      'workers/bi/worker.py', 'tests/oracles/requirements.txt', ...releaseDocs,
      'workers/searxng/launcher.py', 'workers/searxng/shim/pwd.py', 'workers/searxng/settings.yml',
      'apps/launcher/src/web-edge.ts', 'apps/launcher/src/agent-browser.ts', 'apps/launcher/src/searxng.ts',
    ]) {
      assert.deepEqual(Buffer.from(files[path]), readFileSync(path), path);
    }
    for (const path of releaseDocs) {
      for (const [, link] of Buffer.from(files[path]).toString('utf8').matchAll(/\]\(([^)]+)\)/g)) {
        if (/^(?:https?:|#)/.test(link)) continue;
        const target = posix.join(posix.dirname(path), link.split('#', 1)[0]);
        assert.ok(files[target]?.length, path + ' links to ' + target);
      }
    }
    if (bundled) {
      assert.deepEqual(Buffer.from(files['Install OEP.cmd']), readFileSync('scripts/release/Install OEP.cmd'));
      assert.ok(files['vendor/python/Lib/site-packages/pypdfium2_raw/pdfium.dll']?.length);
      assert.ok(files['vendor/python/Lib/site-packages/pypdfium2-5.15.2.dist-info/licenses/BUILD_LICENSES/cibw_musl/libgcc_and_libstdc++.txt']?.length);
      // The bundled SearXNG fallback search: source, OEP's launcher and shim, private wheels and every notice.
      assert.ok(files['vendor/searxng/searx/webapp.py']?.length);
      assert.deepEqual(Buffer.from(files['vendor/searxng/launcher.py']), readFileSync('workers/searxng/launcher.py'));
      assert.deepEqual(Buffer.from(files['vendor/searxng/shim/pwd.py']), readFileSync('workers/searxng/shim/pwd.py'));
      assert.match(Buffer.from(files['vendor/searxng/SOURCE.md']).toString('utf8'), /b5605b8f2fa2591108ab8e3f4fc16e88f7d66fe4/);
      assert.ok(Object.keys(files).some((path) => /^vendor\/searxng\/site-packages\/curl_cffi\.libs\/libcurl-impersonate-[^/]+\.dll$/.test(path)));
      assert.ok(!Object.keys(files).some((path) => path.startsWith('vendor/python/Lib/site-packages/flask/')));
      const thirdParty = Buffer.from(files['THIRD_PARTY_LICENSES.md']).toString('utf8');
      assert.match(thirdParty, /python-docx 1\.2\.0/);
      assert.ok(terminalComponents.some(({ purl }) => purl === 'pkg:pypi/python-docx@1.2.0'));
      assert.ok(files['vendor/python-data/site-packages/docx/__init__.py']?.length);
      for (const text of ['## SearXNG', 'GNU AFFERO GENERAL PUBLIC LICENSE', '## certifi', 'MPL-2.0', 'libcurl-impersonate bundled in curl_cffi',
        'BoringSSL', 'nghttp2']) assert.ok(thirdParty.includes(text), text);
      assert.match(Buffer.from(files['NOTICE']).toString('utf8'), /SearXNG \S+ \(AGPL-3\.0-or-later\)/);
    }
    if (desktop) {
      assert.ok(!Object.keys(files).some((path) => path.startsWith('vendor/node/') || path.startsWith('apps/desktop/')));
      for (const path of ['OEP.exe', 'resources/app/main.cjs', 'resources/app/package.json', 'LICENSES.chromium.html',
        'locales/zh-TW.pak', 'node_modules/@opencode/client/oep-bundle.mjs', 'scripts/windows/Install-OEPDesktop.ps1']) {
        assert.ok(files[path]?.length, path);
      }
      assert.ok(!Object.keys(files).some((path) => path.startsWith('node_modules/effect/') && !/\/licen[cs]e/i.test(path)));
      const licenses = Buffer.from(files['THIRD_PARTY_LICENSES.md']).toString('utf8');
      assert.match(licenses, /## Electron 45\.5\.0[\s\S]*## Build tools[\s\S]*### NSIS 3\.11/);
      assert.equal(JSON.parse(Buffer.from(files['config/release.manifest.json'])).variant, 'desktop');
    }
    assert.match(Buffer.from(files['THIRD_PARTY_LICENSES.md']).toString('utf8'), /AEP Hermes Skill Pack/);
    const skillRoot = 'apps/adapter/default-skills/';
    for (const { name, since } of JSON.parse(Buffer.from(files[skillRoot + 'defaults.json']))) {
      assert.ok(files[skillRoot + name + '/SKILL.md']?.length);
      assert.ok(files[skillRoot + name + '/LICENSE']?.length);
      if (since === 3) assert.ok(files[skillRoot + name + '/ATTRIBUTION.md']?.length, name);
    }
    // The vendored upstream Skills ship exactly their reviewed bytes, and each upstream project is in the license notices.
    const vendored = JSON.parse(Buffer.from(files[skillRoot + 'third-party-skills.json']));
    const thirdPartyText = Buffer.from(files['THIRD_PARTY_LICENSES.md']).toString('utf8');
    const noticeText = Buffer.from(files['NOTICE']).toString('utf8');
    for (const { repo, commit, license } of Object.values(vendored.sources)) {
      assert.ok(thirdPartyText.includes('## ' + repo + ' Skills ' + commit + '\n\nLicense: ' + license + ' (permissive)'), repo);
      assert.ok(noticeText.includes('- ' + repo + ' Skills ' + commit + ' (' + license + ')'), repo);
    }
    assert.match(thirdPartyText, /Apache License\s+Version 2\.0, January 2004/);
    for (const { name, files: list } of vendored.skills) {
      for (const file of list) assert.equal(sha256(files[skillRoot + name + '/' + file.path]), file.sha256, name + '/' + file.path);
    }
    for (const { skill, files: list } of vendored.attachments) {
      for (const file of list) assert.equal(sha256(files[skillRoot + skill + '/' + file.path]), file.sha256, skill + '/' + file.path);
    }
    const second = unzipSync(archives[1]);
    for (const path of ['sbom.cdx.json', 'THIRD_PARTY_LICENSES.md', 'NOTICE']) {
      assert.ok(files[path]?.length);
      assert.deepEqual(files[path], second[path]);
    }
    const manifestPath = 'config/release.manifest.json';
    const manifest = JSON.parse(Buffer.from(files[manifestPath]));
    assert.equal(manifest.version, releaseVersion);
    assert.equal(manifest.channel, /^1\.0\.\d+$/.test(releaseVersion) ? 'colleague-preview' : undefined);
    assert.deepEqual(Object.keys(files), Object.keys(files).sort());
    assert.deepEqual(manifest.files, Object.keys(files).filter((path) => path !== manifestPath).map((path) => ({
      path, size: files[path].byteLength, sha256: sha256(files[path]),
    })));
    assert.ok(!Object.keys(files).some((path) => path.startsWith('.phase0/')));
    if (process.platform === 'win32') {
      const unpacked = join(scratch, 'unpacked');
      for (const [name, bytes] of Object.entries(files)) {
        const target = join(unpacked, name);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, bytes);
      }
      const data = join(scratch, 'data');
      mkdirSync(data);
      const { SystemRoot } = process.env;
      const options = { cwd: unpacked, encoding: 'utf8',
        env: { SystemRoot, PATH: join(SystemRoot, 'System32'), OEP_DATA_DIR: data } };
      const upstream = execFileSync(join(unpacked, 'vendor/opencode/opencode.exe'), ['--version'], options).trim();
      const pin = JSON.parse(Buffer.from(files['config/opencode.pin.json']));
      assert.equal(upstream, 'opencode ' + pin.tag);
      if (bundled) execFileSync(join(unpacked, 'vendor/python/python.exe'), ['-I', '-B', '-c',
        'import openpyxl, defusedxml, et_xmlfile, pypdf, pypdfium2; assert openpyxl.__version__ == "3.1.5" and pypdf.__version__ == "6.21.4"; doc = pypdfium2.PdfDocument.new(); page = doc.new_page(72, 72); assert page.render().width == 72'], options);
      const node = desktop ? join(unpacked, 'OEP.exe') : bundled ? join(unpacked, 'vendor/node/node.exe') : process.execPath;
      execFileSync(node, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e',
        "await import('./apps/launcher/src/web.ts'); const { goldFixture } = await import('./tests/fixtures/knowledge/gold.ts'); goldFixture();"],
      desktop ? { ...options, env: { ...options.env, ELECTRON_RUN_AS_NODE: '1' } } : options);
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
