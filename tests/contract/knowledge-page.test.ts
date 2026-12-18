// Static and unit checks of the Knowledge Application's page (plugins/knowledge/payload/ui, design
// docs/design/KNOWLEDGE_PIPELINE_APP.md §9 S13): its own catalogues cover every string in both languages, it calls only
// the bridge methods of design §6.2 (never a worker-only one), its UI files pass OEP's install check, the bundled SDK
// files are OEP's, and the undo, rejection and error texts follow the design. The page itself runs in
// tests/e2e/knowledge-app-page-browser.test.ts.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { checkUi, type VerifiedPlugin } from '../../apps/adapter/src/plugins/package.ts';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const ui = join(repo, 'plugins', 'knowledge', 'payload', 'ui');
const scripts = readdirSync(ui).filter(name => name.endsWith('.js') && name !== 'app-bridge.js');
const source = (name: string) => readFileSync(join(ui, name), 'utf8');
const parse = (name: string) => ts.createSourceFile(name, source(name), ts.ScriptTarget.Latest, true);

function catalog(locale: string) {
  const file = parse(join('i18n', locale + '.js'));
  const statement = file.statements.find(ts.isExportAssignment);
  assert.ok(statement && ts.isObjectLiteralExpression(statement.expression), locale + ' exports one object');
  const values = new Map<string, string>();
  for (const property of statement.expression.properties) {
    assert.ok(ts.isPropertyAssignment(property) && ts.isStringLiteral(property.name) && ts.isStringLiteral(property.initializer),
      'Catalogue entries are literal key–value pairs');
    assert.ok(!values.has(property.name.text), 'Duplicate key ' + property.name.text);
    assert.ok(property.initializer.text.trim(), 'Empty entry ' + property.name.text);
    values.set(property.name.text, property.initializer.text);
  }
  return values;
}

/** Every string literal in the page's scripts. */
function literals() {
  const found = new Set<string>();
  for (const name of scripts) {
    const visit = (node: ts.Node) => {
      if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) found.add(node.text);
      ts.forEachChild(node, visit);
    };
    visit(parse(name));
  }
  return found;
}

test('the page catalogues have the same keys and placeholders in zh-TW and en, and every key is used', () => {
  const zh = catalog('zh-TW');
  const en = catalog('en');
  assert.deepEqual([...zh.keys()].sort(), [...en.keys()].sort());
  const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort();
  for (const [key, value] of en) assert.deepEqual(placeholders(value), placeholders(zh.get(key)!), 'Placeholders of ' + key);
  const namespaces = new Set([...zh.keys()].map(key => key.split('.')[0]));
  // Method names (repo.list, jobs.start, …) and file names (kb.json) share the pattern; they are not catalogue keys.
  const used = [...literals()].filter(text => /^[a-z][A-Za-z]*(?:\.[A-Za-z0-9-]+)+$/.test(text) && !/\.(?:json|md|js)$/.test(text) &&
    namespaces.has(text.split('.')[0]));
  assert.deepEqual(used.filter(key => !zh.has(key)).sort(), [], 'Keys used but missing');
  const literal = literals();
  assert.deepEqual([...zh.keys()].filter(key => !literal.has(key)).sort(), [], 'Keys never used');
  // The design's own wording (§1, §2.4).
  assert.equal(zh.get('git.missing'), '知識庫需要 Git。請先安裝 Git for Windows（git-scm.com），安裝後重新開啟這個頁面。');
  assert.equal(zh.get('reason.imageFormat'), '請先把圖片轉成 PNG 或 JPEG');
  assert.equal(zh.get('reason.noText'), '這個檔案沒有可讀的文字');
  assert.equal(zh.get('undo.button'), '撤銷上一次');
  assert.equal(zh.get('error.discard'), '捨棄資料夾中的手動修改');
  assert.equal(zh.get('helper.recheck'), '重新檢查');
});

test('the page calls only the bridge methods of design §6.2 and never a worker-only one', () => {
  const allowed = new Set(['host.info', 'ui.ready', 'ui.title', 'ui.key', 'ui.focusExit', 'viewer.get', 'viewer.set', 'viewer.delete',
    'viewer.list', 'jobs.start', 'jobs.watch', 'jobs.unwatch', 'jobs.cancel', 'files.pick', 'repo.list', 'repo.create', 'repo.update', 'repo.delete',
    'repo.revert', 'repo.discard', 'repo.service', 'repo.serviceList', 'repo.clone', 'repo.remote', 'nav.open', 'helpers.list', 'helpers.run',
    // 1.0.1: 名稱與說明 updates core's record; 下載範例 Skill saves a file through OEP.
    'ui.download',
    // 1.0.5: the PDF preview reads pdf.js's CMaps and standard fonts from OEP's copy (a host method of every page).
    'assets.pdf']);
  const called = new Set<string>();
  for (const name of [...scripts, 'app-bridge.js']) {
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'call') {
        const [method] = node.arguments;
        if (method && ts.isStringLiteral(method)) called.add(method.text);
      }
      ts.forEachChild(node, visit);
    };
    visit(parse(name));
  }
  assert.deepEqual([...called].filter(method => !allowed.has(method)).sort(), []);
  for (const method of ['models.generate', 'documents.ocr', 'repo.read', 'repo.apply', 'models.complete']) assert.ok(!called.has(method), method);
  for (const method of ['files.pick', 'repo.list', 'repo.revert', 'repo.remote', 'helpers.run', 'nav.open']) assert.ok(called.has(method), method);
});

test('the page files pass OEP’s UI check, build no HTML from strings, and bundle the SDK files unchanged', () => {
  const files: { path: string; size: number }[] = [];
  const entries = new Map<string, Buffer>();
  const walk = (folder: string, prefix: string) => {
    for (const name of readdirSync(folder)) {
      const path = join(folder, name);
      if (statSync(path).isDirectory()) { walk(path, prefix + name + '/'); continue; }
      const data = readFileSync(path);
      files.push({ path: 'ui/' + prefix + name, size: data.length });
      entries.set('payload/ui/' + prefix + name, data);
    }
  };
  walk(ui, '');
  const manifest = { format: 'oep.app/v1', files, components: { pages: [{ ui: { entry: 'ui/index.html', bridge: '^1.0', minHeight: 480 } }] } };
  const checked = checkUi(manifest as unknown as VerifiedPlugin['manifest'], entries);
  assert.deepEqual(checked?.warnings, []);
  // Code only: comments may name what the page avoids.
  const code = (name: string) => source(name).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  for (const name of scripts) {
    assert.doesNotMatch(code(name), /\binnerHTML\b|\bouterHTML\s*=|insertAdjacentHTML|document\.write/, name);
    assert.doesNotMatch(code(name), /\blocalStorage\b|\bsessionStorage\b|\bfetch\s*\(/, name);
  }
  for (const name of ['app-bridge.js', 'oep-base.css', 'oep-tokens.css']) {
    assert.equal(readFileSync(join(ui, name), 'utf8'), readFileSync(join(repo, 'apps', 'app-sdk', 'lib', name), 'utf8'), name + ' is the SDK copy');
  }
});

test('undo is allowed only on an import HEAD, with a reason otherwise; rejections and errors read as the design says', async () => {
  // The page is plain JavaScript without type declarations (an Application ships only page file types under ui/).
  const page = (name: string) => import(new URL('../../plugins/knowledge/payload/ui/' + name, import.meta.url).href);
  const { setLocale } = await page('i18n.js');
  const { undoBlocked } = await page('kb.js');
  const { describe, rejection, helperReason } = await page('errors.js');
  const { newId } = await page('list.js');
  setLocale('zh-TW');
  const head = (kind: string, extra = {}) => ({ id: 'example-instruments', head: { id: 'a1', time: '2026-12-17T10:02:00Z', kind, ...extra } });
  assert.equal(undoBlocked(head('import'), false), '');
  assert.equal(undoBlocked(head('import'), true), '正在處理，完成後才能撤銷。');
  assert.equal(undoBlocked(head('import', { undoable: false }), false), '只能撤銷這台電腦最後一次的匯入。');
  assert.equal(undoBlocked(head('skill'), false), '更換 Skill 之後不能撤銷。要改回來，請再選一次舊的 Skill。');
  assert.equal(undoBlocked(head('undo'), false), '已經撤銷過了。只能撤銷最後一次匯入。');
  assert.equal(undoBlocked(head('pull'), false), '取得更新之後不能撤銷。');
  assert.equal(undoBlocked(head('create'), false), '還沒有可以撤銷的匯入。');
  assert.equal(undoBlocked({ id: 'x', head: null }, false), '還沒有可以撤銷的匯入。');
  assert.equal(undoBlocked(head('settings'), false), '改過設定或「選用」之後，不能撤銷之前的匯入。');

  assert.equal(rejection({ code: 'image-format' }), '請先把圖片轉成 PNG 或 JPEG');
  assert.equal(rejection({ code: 'no-text', params: { warning: 'local-unavailable' } }), '這個檔案沒有可讀的文字（這台電腦沒有安裝這種語言的 Windows 文字辨識）');
  assert.equal(rejection({ code: 'tag-required', params: { tag: 'topic' } }), '缺少必填標籤 topic');
  assert.equal(rejection({ code: 'raw-missing', params: { sha256: '9f3a2c71d0b4' } }), '引用的原始資料（SHA-256 9f3a…）不在這次的檔案裡');
  assert.equal(rejection({ code: 'unknown-code', reason: 'Worker reason' }), 'Worker reason');
  // The worker's reason is a dict (kbapp/reasons.py): the page shows its locale's text, never [object Object].
  const workerReason = { code: 'card-id-reserved', params: { id: 'con' }, en: 'id con is a reserved Windows name.', 'zh-TW': 'id con 是 Windows 保留名稱。' };
  assert.equal(rejection({ code: 'card-id-reserved', params: { id: 'con' }, reason: workerReason }), 'id con 是 Windows 保留名稱。');
  assert.equal(rejection({ code: 'other', reason: { code: 'other', en: 'Only English.' } }), 'Only English.');
  // A reason without text never shows its code (1.0.1, item E).
  assert.equal(rejection({ ok: false, code: 'run-invalid', params: {}, reason: { code: 'run-invalid', params: {} } }), '這個項目無法使用');

  const refused = (code: string, params = {}) => describe({ code, params });
  assert.equal(refused('service-refused', { reason: 'too-large', limit: 99614720 }).text,
    '這次推送超過知識服務一次能接收的大小（95 MB）。請改成每次匯入後就推送，或請管理員調高上限。');
  assert.deepEqual(refused('service-refused', { reason: 'non-fast-forward' }).action, 'pull');
  // An outdated company service (1.0.1, item D): the owner's sentence, and local knowledge bases are not affected.
  const outdated = '公司知識服務的版本較舊，需要管理員更新後才能使用這個功能。存在『這台電腦』的知識庫不受影響。';
  assert.equal(refused('service-refused', { reason: 'service-outdated' }).text, outdated);
  assert.equal(refused('service-unavailable', { issue: 'service-protocol' }).text, outdated);
  assert.match(refused('service-unreachable').text, /存在『這台電腦』的知識庫不受影響/);
  assert.match(refused('service-signed-out').text, /存在『這台電腦』的知識庫不受影響/);
  assert.doesNotMatch(refused('service-unavailable', { issue: 'something-new' }).text, /something-new/);
  assert.equal(refused('repo-dirty').action, 'discard');
  // Core's codes reach the page as plugin-<code> (design §6.2.1); the page reads the bare name.
  const { asCoreError } = await page('core.js');
  const bridged = asCoreError(Object.assign(new Error('x'), { code: 'plugin-repo-dirty', detail: { code: 'plugin-repo-dirty', params: { issue: 'a' } } }));
  assert.deepEqual([bridged.code, bridged.params], ['repo-dirty', { issue: 'a' }]);
  assert.equal(refused('service-unavailable', { issue: 'service-pin-changed' }).text, '知識服務的安全憑證無法驗證，請管理員協助。存在『這台電腦』的知識庫不受影響。');
  assert.equal(refused('repo-changed').action, 'reload');
  assert.equal(refused('git-missing').action, 'git');
  assert.equal(refused('helper-failed', { helper: 'codex', failure: 'unavailable', reason: 'probe-timeout' }).text, 'Codex 還不能用：檢查逾時。知識庫沒有改變。');
  // A helper file name no folder can hold (output-invalid) is not the same as no card files (output-missing).
  assert.equal(refused('helper-failed', { helper: 'codex', failure: 'output-missing' }).text, 'Codex 沒有產生卡片檔。知識庫沒有改變。');
  assert.equal(refused('helper-failed', { helper: 'codex', failure: 'output-invalid' }).text, 'Codex 產生的檔名無法使用，知識庫沒有改變。');
  assert.equal(helperReason('probe-failed'), '檢查失敗');
  assert.equal(helperReason('probe-timeout'), '檢查逾時');
  assert.equal(helperReason('something-new'), '目前無法使用');

  // The stage row (1.0.1): a ② run passes through ③ at placement; a card import is a ③ run; ① stores raw files.
  const { stageOf, lastLine } = await page('kb.js');
  assert.equal(stageOf('generate', { phase: 'job', step: 'start' }), 'ingest');
  assert.equal(stageOf('generate', { phase: 'helper', index: 1, total: 2 }), 'ingest');
  assert.equal(stageOf('generate', { phase: 'job', step: 'place', percent: 60 }), 'merge');
  assert.equal(stageOf('cards', { phase: 'job', step: 'convert' }), 'merge');
  assert.equal(stageOf('store', { phase: 'job', step: 'place' }), 'raw');
  assert.equal(lastLine({ kind: 'store', stored: [{}, {}], rejected: [{}] }), '上一次：存入 2 個原始資料，1 個無法使用。');
  // The card panel marks the Evidence quotes in the raw text by raw-file number.
  const { evidenceQuotes } = await page('card.js');
  assert.deepEqual(evidenceQuotes([{ name: 'Evidence', body: '> First quote. [raw 1, p. 2]\n\n> Second\n> quote. [raw 2]' }]),
    { 1: ['First quote.'], 2: ['Second\nquote.'] });
  assert.deepEqual(evidenceQuotes([{ name: 'Summary', body: 'x' }]), {});

  setLocale('en');
  assert.equal(rejection({ code: 'image-format' }), 'Convert the image to PNG or JPEG first');
  assert.equal(undoBlocked(head('skill'), false), 'A Skill change cannot be undone. To go back, choose the old Skill again.');
  assert.equal(refused('helper-failed', { helper: 'codex', failure: 'output-invalid' }).text, 'Codex wrote files with names OEP cannot use. Nothing changed.');

  // Knowledge-base ids: lowercase ASCII words from the name, or kb-<random> for a name without them; never a taken id.
  assert.equal(newId('Example Instruments 2', new Set()), 'example-instruments-2');
  assert.match(newId('範例儀器', new Set()), /^kb-[0-9a-f]{6}$/);
  assert.match(newId('Example', new Set(['example'])), /^example-[0-9a-f]{6}$/);
});

test('1.0.3 stage 5 測試: the question set exports in the legacy format and as CSV, results read plainly', async () => {
  const page = (name: string) => import(new URL('../../plugins/knowledge/payload/ui/' + name, import.meta.url).href);
  const { setLocale } = await page('i18n.js');
  const { exportJson, exportCsv, scoreOf, outcomeOf, checkLines, typeName } = await page('bench.js');
  const { describe, testError } = await page('errors.js');
  setLocale('zh-TW');
  const questions = [
    { id: 'q-1', query: 'X100 的校正週期？', answer: '18 個月', class: 'answerable', evidence: ['x100-calibration-interval'] },
    { id: 'q-2', query: 'Does the "X200" have, a panel?', answer: null, class: 'no-evidence', evidence: [] },
  ];
  // The earlier Knowledge page's export: a JSON array of { id, query, answer, class, evidence }.
  assert.deepEqual(JSON.parse(exportJson(questions)), questions);
  assert.equal(exportCsv(questions), '\ufeffquestion,answer,cards,type\r\nX100 的校正週期？,18 個月,x100-calibration-interval,answerable\r\n' +
    '"Does the ""X200"" have, a panel?",,,no-evidence\r\n');
  // (1.0.4: an import is merged into the stored set by the worker, kbapp/bench.py merge.)
  assert.deepEqual(scoreOf([{ state: 'done', result: { match: true } }, { state: 'done', result: { match: false } }, { state: 'failed' }, { state: 'cancelled' }]),
    { total: 4, matched: 1, unknown: 0, failed: 1, done: 3 });
  // 1.0.4: an unreadable verdict is 無法判斷, never 符合 and not counted as a match.
  assert.equal(outcomeOf({ match: false, outcome: 'unknown' }), 'unknown');
  assert.equal(outcomeOf({ match: true }), 'match');
  assert.equal(outcomeOf({ match: false }), 'mismatch');
  assert.equal(scoreOf([{ state: 'done', result: { match: false, outcome: 'unknown' } }]).unknown, 1);
  // 1.0.4: 5 測試 never changes the knowledge base, so its messages give only the plain reason.
  assert.equal(describe(testError({ code: 'model-unavailable' })).text, 'Gateway 模型沒有回應。');
  assert.equal(describe({ code: 'model-unavailable' }, { test: true }).text, 'Gateway 模型沒有回應。');
  assert.equal(describe({ code: 'model-unavailable' }).text, 'Gateway 模型沒有回應。知識庫沒有改變。');
  assert.equal(describe(testError({ code: 'cancelled' })).text, '已取消。');
  assert.equal(describe(testError({ code: 'helper-failed', params: { helper: 'codex', failure: 'output-missing' } })).text, 'Codex 沒有寫出回答。');
  assert.equal(describe(testError({ code: 'something-new' })).text, '沒有完成。請再試一次；如果一直發生，請告訴管理員代碼「something-new」。');
  for (const code of ['model-unavailable', 'context-too-long', 'cancelled', 'timed-out', 'run-invalid', 'helper-failed']) {
    for (const failure of ['unavailable', 'secret', 'input-limit', 'timeout', 'output-missing', 'output-invalid', 'other']) {
      assert.doesNotMatch(describe(testError({ code, params: { helper: 'codex', failure, reason: 'missing' } })).text, /知識庫沒有改變/);
    }
  }
  setLocale('en');
  assert.equal(describe(testError({ code: 'model-unavailable' })).text, 'The Gateway model did not answer.');
  setLocale('zh-TW');
  assert.equal(typeName('no-evidence'), '知識庫沒有答案');
  assert.equal(typeName('made-up'), '可回答');
  assert.deepEqual(checkLines({ checks: { cards: { ok: false, missing: ['a', 'b'] }, answer: { ok: true, reason: '都是 18 個月' } } }),
    ['預期卡片：沒有引用 a, b', '答案判斷：一致 （都是 18 個月）']);
  assert.deepEqual(checkLines({ checks: { refusal: { ok: true } } }), ['回答「知識庫沒有答案」：是']);
  assert.deepEqual(checkLines({ found: true, checks: {} }), ['這題沒有預期答案或卡片：AI 有回答']);
  assert.deepEqual(checkLines({ checks: { answer: { ok: null } } }), ['答案判斷：無法判斷是否一致']);
  // An empty extraction (1.0.3, item B) reads in plain words.
  assert.match(describe({ code: 'cards-none' }).text, /^AI 沒有從這些原始資料做出任何卡片/);
});
