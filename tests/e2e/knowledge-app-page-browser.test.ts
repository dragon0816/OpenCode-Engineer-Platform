// The Knowledge Application's page (design docs/design/KNOWLEDGE_PIPELINE_APP.md §1, §9 S13) in Chromium, inside the
// sandboxed frame and CSP OEP gives it, against the fake core of plugins/knowledge/dev: both screens and the card
// panel in zh-TW and en, path ① with Claude Code and scanned files, path ②, undo and why it is disabled, 更換 Skill with
// the C1 removals, helper readiness with 重新檢查, Git missing, knowledge-service refusals, manual edits, cloning, and
// keyboard and label basics. Synthetic data only. Screenshots go to OEP_KNOWLEDGE_PAGE_SCREENSHOTS when it is set.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { frameAt, type AppFrame } from './application-frame.ts';
import { chromium } from './chromium.ts';
import { startKnowledgePageHost, type KnowledgePageHost } from './knowledge-page-host.ts';
import { dataDirectory } from './test-data.ts';

type Browser = Awaited<ReturnType<typeof chromium>>;
let browser: Browser;
let host: KnowledgePageHost;
let frame: AppFrame;

const q = (selector: string) => JSON.stringify(selector);
const text = (selector: string) => `(document.querySelector(${q(selector)})?.textContent ?? '')`;

before(async () => {
  const root = dataDirectory();
  host = await startKnowledgePageHost();
  browser = await chromium(join(root, 'chromium'));
  await browser.command('Emulation.setDeviceMetricsOverride', { width: 1100, height: 900, deviceScaleFactor: 1, mobile: false });
});
after(async () => {
  await browser?.close();
  await host?.close();
});

async function open(query = '') {
  await frame?.detach().catch(() => {});
  await browser.command('Page.navigate', { url: host.url + query });
  await browser.ready(`document.body.hasAttribute('data-ready')`, 30_000);
  frame = await frameAt(browser, '/ui/index.html');
  // OEP moves focus into the page frame when it opens (APPLICATION_SELF_CONTAINED_UI §2.4); Chromium lets a
  // cross-origin frame move focus inside itself only after that.
  await browser.evaluate(`document.querySelector('iframe').focus()`);
  return frame;
}

const fake = <T = unknown>(expression: string) => browser.evaluate<T>(`(() => { const fake = window.fake; return ${expression}; })()`);
/** Waits for a condition in the page; on a timeout the error carries what the page showed and the last calls. */
async function ready(expression: string, timeout?: number) {
  try { return await frame.ready(expression, timeout); }
  catch (error) {
    const shown = await frame.dom<string>(`document.body.innerText.slice(0, 1500)`).catch(() => '?');
    const calls = await fake<string>(`JSON.stringify(fake.calls.slice(-6).map(call => call.method + ' ' + JSON.stringify(call.params).slice(0, 120)))`).catch(() => '?');
    throw new Error(`${(error as Error).message}
Page: ${shown}
Calls: ${calls}`, { cause: error });
  }
}
const read = (selector: string) => frame.dom<string>(text(selector));

async function click(selector: string) {
  await ready(`Boolean(document.querySelector(${q(selector)})) && !document.querySelector(${q(selector)}).disabled`);
  await frame.dom(`document.querySelector(${q(selector)}).click()`);
}

async function type(selector: string, value: string) {
  await ready(`Boolean(document.querySelector(${q(selector)}))`);
  await frame.dom(`(() => {
    const field = document.querySelector(${q(selector)});
    field.value = ${JSON.stringify(value)};
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
}

async function choose(selector: string, value: string) {
  await ready(`Boolean(document.querySelector(${q(selector)}))`);
  await frame.dom(`(() => { const field = document.querySelector(${q(selector)}); field.value = ${JSON.stringify(value)};
    field.dispatchEvent(new Event('change', { bubbles: true })); })()`);
}

async function screenshot(name: string) {
  const folder = process.env.OEP_KNOWLEDGE_PAGE_SCREENSHOTS;
  if (!folder) return;
  mkdirSync(folder, { recursive: true });
  await delay(250);
  const { data } = await browser.command<{ data: string }>('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(folder, name + '.png'), Buffer.from(data, 'base64'));
}

async function openKb(title: string) {
  await ready(`[...document.querySelectorAll('#kb-rows button')].some(button => button.textContent === ${q(title)})`);
  await frame.dom(`[...document.querySelectorAll('#kb-rows button')].find(button => button.textContent === ${q(title)}).click()`);
  await ready(`${text('#kb-title')} === ${q(title)} && Boolean(document.querySelector('#card-list, #cards-empty'))`);
}

/** Every control has a name a screen reader can say (labels basics). */
async function unlabelled() {
  return frame.dom<string[]>(`[...document.querySelectorAll('button, input, select, summary')].filter(item => {
    if (item.closest('[hidden]')) return false;
    if (item.getAttribute('aria-label')) return false;
    if (item.matches('input, select')) return !(item.closest('label') || (item.id && document.querySelector('label[for="' + item.id + '"]')));
    return !item.textContent.trim();
  }).map(item => item.outerHTML.slice(0, 80))`);
}

test('the list screen shows the knowledge bases with counts and status, in zh-TW and in English', async () => {
  await open();
  await ready(`${text('#list-title')} === '知識庫'`);
  await ready(`[...document.querySelectorAll('#kb-rows tr')].length === 2`);
  await ready(`[...document.querySelectorAll('#kb-rows .state')].every(cell => cell.textContent === '可查詢')`);
  const rows = await frame.dom<string[][]>(`[...document.querySelectorAll('#kb-rows tr')].map(row => [...row.children].map(cell => cell.textContent))`);
  const instruments = rows.find(row => row[0].startsWith('Example instruments'))!;
  assert.deepEqual(instruments.slice(1, 3), ['3', '2']);
  assert.ok(rows.some(row => row[0].includes('知識服務')), 'a linked knowledge base is marked');
  assert.deepEqual(await unlabelled(), []);
  await screenshot('1-list-zh-TW');

  // The language follows OEP while the page is open.
  await browser.evaluate(`(() => { const select = document.querySelector('#locale'); select.value = 'en'; select.dispatchEvent(new Event('change')); })()`);
  await ready(`${text('#list-title')} === 'Knowledge' && ${text('#new-kb')} === '+ New knowledge base'`);
  await ready(`[...document.querySelectorAll('#kb-rows .state')].every(cell => cell.textContent === 'Ready')`);
  await screenshot('1-list-en');
});

test('Git missing shows only the install message, with help and 重新檢查', async () => {
  await open('?git=missing');
  await ready(`Boolean(document.querySelector('#git-missing'))`);
  assert.equal(await read('#git-message'), '知識庫需要 Git。請先安裝 Git for Windows（git-scm.com），安裝後重新開啟這個頁面。');
  assert.equal(await frame.dom('document.querySelectorAll("#new-kb, #kb-rows").length'), 0);
  await click('#git-help');
  await ready(`document.querySelector('#help-dialog')?.open && document.activeElement?.id === 'help-git'`);
  assert.match(await read('#help-git'), /git-scm\.com/);
  await screenshot('2-git-missing-help');
  await click('#help-close');
  await fake(`fake.git = 'found'`);
  await click('#git-recheck');
  await ready(`[...document.querySelectorAll('#kb-rows tr')].length === 2`);
});

test('a new knowledge base gets a checked Skill and opens empty, with undo disabled and the reason', async () => {
  await open();
  await click('#new-kb');
  await ready(`document.querySelector('#create-dialog')?.open`);
  assert.equal(await frame.dom('document.activeElement.id'), 'create-name');
  await type('#create-name', 'Example devices');
  await type('#create-about', 'Synthetic device notes');
  assert.equal(await frame.dom('document.querySelector("#create-submit").disabled'), true);
  // A Skill the check refuses says why; a good one shows its tags and sections.
  await fake(`fake.picks.push({ names: ['bad-SKILL.md'] }, { names: ['notes.txt', 'SKILL.md'] }, { names: ['SKILL.md'] })`);
  await click('#create-skill');
  await ready(`${text('#create-skill-state')}.startsWith('這個 Skill 不能用：第 4 行的格式不對')`);
  await click('#create-skill');
  await ready(`${text('#create-skill-state')} === '請只選一個 SKILL.md 檔案。'`);
  await click('#create-skill');
  await ready(`${text('#create-skill-state')} === '✓ 2 種標籤、2 個段落'`);
  await screenshot('3-create-dialog');
  await click('#create-submit');
  await ready(`${text('#kb-title')} === 'Example devices'`);
  await ready(`Boolean(document.querySelector('#cards-empty'))`);
  assert.equal(await read('#last-line'), '還沒有處理過資料。');
  assert.equal(await frame.dom('document.querySelector("#undo").disabled'), true);
  assert.equal(await read('#undo-reason'), '還沒有可以撤銷的匯入。');
  const created = await fake<{ id: string; title: string; about: string }>(`fake.calls.find(call => call.method === 'repo.create').params`);
  assert.deepEqual(created, { id: 'example-devices', title: 'Example devices', about: 'Synthetic device notes' });
});

test('path ① with Claude Code: scans, PNG/JPEG-only and unreadable files are rejected with reasons; undo once', async () => {
  await open();
  await openKb('Example instruments');
  await fake(`fake.picks.push({ names: ['manual-a.pdf', 'scan-b.pdf', 'photo.tiff', 'blank-scan.pdf', 'bad-c.pdf'] })`);
  assert.equal(await frame.dom('document.querySelector("#raw-start").disabled'), true);
  await click('#raw-files');
  await ready(`${text('#raw-picked')} === '5 個檔案'`);
  await choose('#processor', 'claude-code');
  await click('#raw-start');
  await ready(`${text('#last-line')}.startsWith('上一次：2 張接受，3 張退回')`, 30_000);
  assert.match(await read('#last-line'), /1 個掃描檔用文字辨識讀取。/);
  await click('#toggle-rejected');
  const reasons = await frame.dom<string[]>(`[...document.querySelectorAll('#rejected li')].map(item => item.textContent)`);
  assert.deepEqual(reasons, [
    '✗photo.tiff請先把圖片轉成 PNG 或 JPEG',
    '✗blank-scan.pdf這個檔案沒有可讀的文字（這台電腦沒有安裝這種語言的 Windows 文字辨識）',
    '✗bad-c.md缺少必填標籤 topic',
  ]);
  // One helper run per readable file, with staged inputs only and the job's own output handle filled in.
  // Core's shape: { repo: { id, paths }, outputs: [{ handle, paths }] } (design §6.2, core B).
  type Inputs = { repo?: { id: string; paths: string[] }; outputs?: ({ handle: string; paths: string[] } | string)[] };
  const runs = await fake<{ helper: string; prompt: string; inputs: Inputs }[]>(`fake.calls.filter(call => call.method === 'helpers.run').map(call => call.params)`);
  assert.equal(runs.length, 3);
  for (const run of runs) {
    assert.equal(run.helper, 'claude-code');
    assert.equal(run.prompt, 'Synthetic runner prompt', 'a task without its own prompt uses next.helperPrompt');
    assert.deepEqual(run.inputs.repo?.paths, ['skill/SKILL.md']);
    assert.ok(run.inputs.outputs?.some(item => typeof item === 'object' && item.handle.startsWith('out-job-') && item.paths.length === 1),
      JSON.stringify(run.inputs));
  }
  await ready(`${text('#cards-title')} === '5 張卡片 · 4 份原始資料'`);
  await screenshot('4-kb-after-run-zh-TW');

  // 撤銷上一次 asks first, then reverts HEAD; after that it is disabled with the reason.
  await click('#undo');
  await ready(`document.querySelector('#undo-confirm')?.open`);
  assert.equal(await read('#undo-confirm p'), '上一次加入的 2 張卡片和它們的原始資料會移除。');
  await click('#undo-confirm-yes');
  await ready(`${text('#last-line')} === '已撤銷上一次匯入。'`);
  await ready(`${text('#cards-title')} === '3 張卡片 · 2 份原始資料'`);
  assert.equal(await frame.dom('document.querySelector("#undo").disabled'), true);
  assert.equal(await read('#undo-reason'), '已經撤銷過了。只能撤銷最後一次匯入。');
  assert.equal(await fake(`fake.head('example-instruments').kind`), 'undo');
});

test('helper readiness: probe-timeout and probe-failed say why, and 重新檢查 checks again', async () => {
  await open();
  await openKb('Example instruments');
  await choose('#processor', 'codex');
  await ready(`${text('#processor-state')}.startsWith('Codex 還不能用：檢查逾時。')`);
  assert.match(await read('#processor option[value=codex]'), /還不能用/);
  await fake(`fake.picks.push({ names: ['manual-z.pdf'] })`);
  await click('#raw-files');
  await ready(`document.querySelector('#raw-start').disabled && ${text('#raw-reason')} === '請換一個處理方式，或先讓它可以使用。'`);
  await screenshot('5-helper-not-ready');
  await fake(`fake.recheck.codex = { ready: false, reason: 'probe-failed' }`);
  await click('#helper-recheck');
  await ready(`${text('#processor-state')}.startsWith('Codex 還不能用：檢查失敗。')`);
  assert.ok(await fake(`fake.calls.some(call => call.method === 'helpers.list' && call.params.recheck === true)`));
  await fake(`fake.recheck.codex = { ready: true }`);
  await click('#helper-recheck');
  await ready(`!document.querySelector('#processor-state') && !document.querySelector('#raw-start').disabled`);
  // A helper that stops being ready during the run gets its own message, and nothing changes.
  const before = await fake<string>(`fake.head('example-instruments').id`);
  await fake(`fake.helperFailure = { code: 'helper-failed', params: { helper: 'codex', failure: 'unavailable', reason: 'signed-out' } }`);
  await click('#raw-start');
  await ready(`${text('#kb-error')}.startsWith('Codex 還不能用：尚未登入。知識庫沒有改變。')`, 30_000);
  assert.ok(await frame.dom(`Boolean(document.querySelector('#error-recheck'))`));
  assert.equal(await fake(`fake.head('example-instruments').id`), before);
});

test('path ② imports ready cards; rejected cards list their reasons', async () => {
  await open();
  await openKb('Example instruments');
  await fake(`fake.picks.push({ names: ['x300-overview.md', 'bad-d.md', 'orphan-e.md', 'weird-f.md'] }, { folder: 'raw', names: ['x300-manual.pdf'], count: 1 })`);
  await click('#cards-files');
  await click('#cards-folder');
  await ready(`${text('#cards-picked')} === '4 個檔案、1 個資料夾'`);
  await click('#cards-start');
  await ready(`${text('#last-line')}.startsWith('上一次：1 張接受，3 張退回')`, 30_000);
  await click('#toggle-rejected');
  const reasons = await frame.dom<string[]>(`[...document.querySelectorAll('#rejected .reason')].map(item => item.textContent)`);
  assert.equal(reasons[0], '缺少必填標籤 topic');
  assert.match(reasons[1], /^引用的原始資料（SHA-256 [0-9a-f]{4}…）不在這次的檔案裡$/);
  assert.equal(reasons[2], 'Synthetic worker reason');
  assert.equal(await fake(`fake.calls.filter(call => call.method === 'helpers.run').length`), 0);
  assert.equal(await frame.dom('document.querySelector("#undo").disabled'), false);
});

test('更換 Skill redoes the cards in one run, lists removed imported cards (C1) and then disables undo', async () => {
  await open();
  await openKb('Example instruments');
  await frame.dom(`document.querySelector('#kb-menu').open = true`);
  await click('#menu-skill');
  await ready(`document.querySelector('#skill-dialog')?.open`);
  assert.match(await read('#skill-dialog'), /更換後不能撤銷/);
  await fake(`fake.picks.push({ names: ['SKILL-v2.md'] })`);
  await click('#skill-choose');
  await ready(`${text('#skill-state')} === '✓ 2 種標籤、2 個段落'`);
  await choose('#skill-processor', 'codex');
  await ready(`document.querySelector('#skill-submit').disabled && !document.querySelector('#skill-helper').hidden`);
  await choose('#skill-processor', 'gateway');
  await screenshot('6-change-skill');
  await click('#skill-submit');
  await ready(`${text('#last-line')}.startsWith('已更換 Skill：2 張重新產生，0 張退回，移除 1 張匯入的卡片')`, 30_000);
  assert.equal(await read('#removed p'), '這 1 張匯入的卡片不符合新的 Skill，已移除。請修正後再匯入：');
  assert.equal(await frame.dom(`[...document.querySelectorAll('#removed li')].map(item => item.textContent).join('|')`),
    '✗X200 safety notes (x200-safety-notes)標籤 topic 不能是「safety」');
  assert.equal(await frame.dom('document.querySelector("#undo").disabled'), true);
  assert.equal(await read('#undo-reason'), '更換 Skill 之後不能撤銷。要改回來，請再選一次舊的 Skill。');
  await ready(`${text('#kb-skill')} === 'Skill：skill-v2'`);
  assert.equal(await fake(`fake.head('example-instruments').kind`), 'skill');
  await screenshot('6-after-skill-change');
});

test('the card panel shows the header, sections and raw references, opens a raw file and closes with Escape', async () => {
  await open();
  await openKb('Example instruments');
  await frame.dom(`document.querySelector('[data-card="x100-calibration-interval"]').focus()`);
  await click('[data-card="x100-calibration-interval"]');
  await ready(`${text('#card-panel-title')} === 'X100 calibration interval'`);
  const panel = await read('#card-panel');
  for (const part of ['x100-calibration-interval', 'product: X100', 'topic: calibration', 'part-of →', 'x100-accessories（尚未匯入）', '摘要', '依據',
    'Specifications', 'p. 12']) assert.ok(panel.includes(part), part + ' in ' + panel);
  assert.deepEqual(await unlabelled(), []);
  await screenshot('7-card-panel');
  await click('#card-raw button');
  const opened = await fake<{ target: string; id: string; path: string }>(`fake.opened.at(-1)`);
  assert.equal(opened.target, 'repo-file');
  assert.equal(opened.id, 'example-instruments');
  assert.match(opened.path, /^raw\/[0-9a-f]{12}-x100-user-manual\.pdf$/);
  // A relation opens the related card in the same panel.
  await frame.dom(`[...document.querySelectorAll('#card-relations button')][0].click()`);
  await ready(`${text('#card-panel-title')} === 'X100 front panel overview'`);
  await frame.dom(`document.querySelector('#card-panel').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await ready(`!document.querySelector('#card-panel') && document.activeElement?.dataset.card === 'x100-calibration-interval'`);
});

test('knowledge-service push refusals, pull and the undo reason after it', async () => {
  await open();
  await openKb('Example procedures');
  assert.equal(await frame.dom('document.querySelector("#undo").disabled'), true);
  assert.equal(await read('#undo-reason'), '只能撤銷這台電腦最後一次的匯入。');
  const push = async () => { await frame.dom(`document.querySelector('#kb-menu').open = true`); await click('#menu-push'); };
  await fake(`fake.remoteRefusal = { code: 'service-refused', params: { reason: 'too-large', limit: 99614720 } }`);
  await push();
  await ready(`${text('#kb-error')} === '這次推送超過知識服務一次能接收的大小（95 MB）。請改成每次匯入後就推送，或請管理員調高上限。'`);
  await screenshot('8-push-too-large');
  await fake(`fake.remoteRefusal = { code: 'service-refused', params: { reason: 'non-fast-forward' } }`);
  await push();
  await ready(`${text('#kb-error')}.startsWith('知識服務上有這台電腦還沒有的變更。')`);
  await fake(`fake.remoteRefusal = { code: 'service-refused', params: { reason: 'service-outdated' } }`);
  await push();
  await ready(`${text('#kb-error')} === '知識服務版本太舊，請管理員更新。'`);
  await fake(`fake.remoteRefusal = { code: 'repo-diverged' }`);
  await frame.dom(`document.querySelector('#kb-menu').open = true`);
  await click('#menu-pull');
  await ready(`${text('#kb-error')}.startsWith('這台電腦和知識服務各自有新的變更，無法自動合併。')`);
  await fake(`fake.service.state = 'signed-out'`);
  await push();
  await ready(`${text('#kb-error')}.startsWith('尚未連上知識服務。') && Boolean(document.querySelector('#error-connect'))`);
  // Signing in needs the service address (repo.service connect { url }); OEP keeps it and the sign-in.
  await click('#error-connect');
  await ready(`Boolean(document.querySelector('#connect-dialog #service-url'))`);
  await frame.dom(`document.querySelector('#service-url').value = 'https://knowledge.example.com'`);
  await click('#service-connect');
  await ready(`${text('#kb-note')} === '已連上知識服務。'`);
  assert.ok(await fake(`fake.calls.some(call => call.method === 'repo.service' && call.params.action === 'connect' && call.params.url === 'https://knowledge.example.com')`));
  await push();
  await ready(`${text('#kb-note')}.startsWith('已推送到知識服務')`);
  await frame.dom(`document.querySelector('#kb-menu').open = true`);
  await click('#menu-pull');
  await ready(`${text('#last-line')} === '已從知識服務取得更新。'`, 30_000);
  await ready(`${text('#cards-title')} === '2 張卡片 · 1 份原始資料'`);
  assert.equal(await read('#undo-reason'), '取得更新之後不能撤銷。');
});

test('manual edits in the folder refuse a run and can be discarded after a confirmation', async () => {
  await open();
  await openKb('Example instruments');
  await fake(`fake.kb('example-instruments').dirty = true`);
  await fake(`fake.picks.push({ names: ['manual-q.pdf'] })`);
  await click('#raw-files');
  await click('#raw-start');
  await ready(`${text('#kb-error')}.startsWith('有人在資料夾裡手動改過檔案，所以這次沒有執行。')`, 30_000);
  await click('#discard');
  await ready(`document.querySelector('#discard-confirm')?.open`);
  await click('#discard-confirm-yes');
  await ready(`${text('#kb-note')} === '已捨棄手動修改。'`);
  assert.equal(await fake(`fake.kb('example-instruments').dirty`), false);
});

test('copy from the knowledge service, rebuild the index on open, and the English KB screen', async () => {
  await open('?locale=en');
  await ready(`${text('#list-title')} === 'Knowledge'`);
  await click('#clone-kb');
  await ready(`document.querySelectorAll('#clone-list button').length === 2`);
  assert.equal(await read('#clone-list button[data-repository="svc-shared-procedures"]'), 'Already on this computer');
  await screenshot('9-clone-dialog-en');
  await click('#clone-list button[data-repository="svc-example-manuals"]');
  await ready(`${text('#kb-title')} === 'Example manuals' && Boolean(document.querySelector('#card-list'))`, 30_000);
  assert.ok(await fake(`fake.calls.some(call => call.method === 'jobs.start' && call.params.input.op === 'index')`));
  await ready(`${text('#undo-reason')} === 'Only the latest import made on this computer can be undone.'`);
  assert.equal(await read('#raw-title'), '① Add raw data');
  assert.deepEqual(await unlabelled(), []);
  await screenshot('9-kb-en');
});

test('keyboard: the new-KB dialog, the ⋯ menu and help work without a mouse', async () => {
  await open();
  await ready(`Boolean(document.querySelector('#new-kb'))`);
  await frame.dom(`document.querySelector('#new-kb').focus()`);
  await frame.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
  await frame.command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await ready(`document.querySelector('#create-dialog')?.open && document.activeElement?.id === 'create-name'`);
  await frame.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await frame.command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await ready(`!document.querySelector('#create-dialog')`);
  await openKb('Example instruments');
  await frame.dom(`document.querySelector('#kb-menu summary').focus()`);
  await frame.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 });
  await ready(`document.querySelector('#kb-menu').open && document.activeElement?.id === 'menu-skill'`);
  await frame.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 });
  await ready(`document.activeElement?.id === 'menu-index'`);
  await frame.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await ready(`!document.querySelector('#kb-menu').open && document.activeElement?.closest('#kb-menu') !== null`);
  await click('#help');
  await ready(`document.querySelector('#help-dialog')?.open && document.activeElement?.id === 'help-close'`);
  assert.match(await read('#help-scans'), /請先把圖片轉成 PNG 或 JPEG/);
  await screenshot('10-help');
});
