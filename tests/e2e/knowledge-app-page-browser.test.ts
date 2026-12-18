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
    const shown = await frame.dom<string>(`[...document.querySelectorAll("#stages [role=tab], #kb-error, #kb-note, #push-error, .tab-panel h2, #last-line")].map(item => item.id + "=" + item.textContent).join(" | ")`).catch(() => '?');
    const calls = await fake<string>(`'running: ' + [...fake.jobs.keys()].join(',') + ' | ' + fake.calls.slice(-12).map(call => call.method + ' ' + JSON.stringify(call.params).slice(0, 90)).join(' ; ')`).catch(() => '?');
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

/** Opens a knowledge base from the list; it opens on the tab it was left on (原始資料 the first time). */
async function openKb(title: string) {
  await ready(`[...document.querySelectorAll('#kb-rows button')].some(button => button.textContent === ${q(title)})`);
  await frame.dom(`[...document.querySelectorAll('#kb-rows button')].find(button => button.textContent === ${q(title)}).click()`);
  await ready(`${text('#kb-title')} === ${q(title)} && Boolean(document.querySelector('#raw-list, #raw-empty, [role=tabpanel]:not(#tab-raw)'))`);
}

/** Opens a stage tab (or 設定) from the stage row. */
async function tab(name: string) {
  await click(`#tab-${name}-button`);
  await ready(`document.querySelector('#tab-${name}-button').getAttribute('aria-selected') === 'true' && Boolean(document.querySelector('#tab-${name}'))`);
}

/** Waits until no stage, index rebuild or push is running (the progress line is gone). */
const idle = () => ready(`document.querySelector('#progress')?.hidden !== false`, 30_000);

const stageState = (name: string) => frame.dom<string>(`document.querySelector('#tab-${name}-button')?.dataset.state ?? ''`);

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

test('a new knowledge base needs no Skill: the built-in Skill is used, and the example Skill downloads', async () => {
  await open();
  await click('#new-kb');
  await ready(`document.querySelector('#create-dialog')?.open`);
  assert.equal(await frame.dom('document.activeElement.id'), 'create-name');
  assert.equal(await frame.dom('document.querySelector("#create-submit").disabled'), true);
  await type('#create-name', 'Example devices');
  await type('#create-about', 'Synthetic device notes');
  // The name is all a new knowledge base needs (1.0.1, item B).
  await ready(`!document.querySelector('#create-submit').disabled`);
  assert.equal(await read('#create-skill-state'), '未選擇：使用內建的通用 Skill');
  await click('#create-example');
  await ready(`${text('#create-skill-state')}.startsWith('已下載「產品規格書」範例 Skill')`);
  const saved = await fake<{ name: string; type: string; text: string }>(`fake.downloads.at(-1)`);
  // 1.0.6: the download name and the first lines say it is for product datasheets only and should be adapted.
  assert.equal(saved.name, '範例Skill-產品規格書專用-請先改寫.md');
  assert.match(saved.text, /^---\n# 這是「產品規格書（datasheet）」專用的範例 Skill/);
  assert.match(saved.text, /請先依照你的資料改寫/);
  assert.match(saved.text, /\ncard-format: oep\.card\/1\n/);
  // Any file is taken as it is (1.0.1, item A): nothing is checked, the dialog only names it.
  await fake(`fake.picks.push({ names: ['notes-without-header.txt'] })`);
  await click('#create-skill');
  await ready(`${text('#create-skill-state')} === '已選擇：notes-without-header.txt'`);
  assert.equal(await fake(`fake.calls.filter(call => call.method === 'jobs.start' && call.params.input.op === 'skill-check').length`), 0);
  await screenshot('3-create-dialog');
  await click('#create-cancel');
  await ready(`!document.querySelector('#create-dialog')`);
  await click('#new-kb');
  await type('#create-name', 'Example devices');
  await click('#create-submit');
  await ready(`${text('#kb-title')} === 'Example devices'`);
  await ready(`${text('#kb-skill')} === 'Skill：內建通用 Skill · 未使用自訂標籤'`);
  await ready(`Boolean(document.querySelector('#raw-empty'))`);
  assert.equal(await read('#raw-empty'), '還沒有原始資料。');
  // 1.0.6: 推送 is always there; a knowledge base only on this computer is offered 放到知識服務 there.
  assert.deepEqual(await frame.dom<string[]>(`[...document.querySelectorAll('#stages [role=tab]')].map(item => item.id)`),
    ['tab-raw-button', 'tab-ingest-button', 'tab-merge-button', 'tab-edition-button', 'tab-test-button', 'tab-push-button', 'tab-settings-button']);
  await tab('merge');
  assert.equal(await read('#last-line'), '還沒有處理過資料。');
  assert.equal(await frame.dom('document.querySelector("#undo").disabled'), true);
  assert.equal(await read('#undo-reason'), '還沒有可以撤銷的匯入。');
  const created = await fake<{ id: string; title: string; about: string }>(`fake.calls.find(call => call.method === 'repo.create').params`);
  assert.deepEqual(created, { id: 'example-devices', title: 'Example devices', about: '' });
});

test('stage 1 keeps raw files with their conversion state and preview; stage 2 makes cards with Claude Code; undo once', async () => {
  await open();
  await openKb('Example instruments');
  assert.equal(await read('#raw-list-title'), '知識庫裡的原始資料（2）');
  assert.equal(await frame.dom('document.querySelector("#run-raw").disabled'), true);
  assert.equal(await read('#run-raw-reason'), '請先選擇檔案或資料夾。');
  // A scan is read with OCR; a scan without readable text and a TIFF image are refused with their reasons.
  await fake(`fake.picks.push({ names: ['manual-a.pdf', 'scan-b.pdf', 'photo.tiff', 'blank-scan.pdf', 'bad-c.pdf'] })`);
  await click('#raw-files');
  await ready(`${text('#raw-picked')} === '5 個檔案'`);
  await click('#run-raw');
  await ready(`${text('#kb-note')}.startsWith('已存入 3 個檔案（0 個原本就有，2 個無法使用）')`, 30_000);
  assert.match(await read('#kb-note'), /1 個掃描檔用文字辨識讀取。$/);
  assert.equal(await stageState('raw'), 'done');
  assert.match(await read('#tab-raw-button'), /完成 · 3\/5 個檔案/);
  assert.deepEqual(await frame.dom<string[]>(`[...document.querySelectorAll('#raw-rejected li')].map(item => item.textContent)`), [
    '✗photo.tiff請先把圖片轉成 PNG 或 JPEG',
    '✗blank-scan.pdf這個檔案沒有可讀的文字（這台電腦沒有安裝這種語言的 Windows 文字辨識）',
  ]);
  await ready(`${text('#raw-list-title')} === '知識庫裡的原始資料（5）'`);
  assert.match(await read('#raw-list'), /還沒做成卡片/);
  // Names as the person gave them, without the stored file's hash prefix.
  assert.match(await read('#raw-list'), /scan-b\.pdf/);
  assert.doesNotMatch(await read('#raw-list'), /[0-9a-f]{12}-/);
  // A file's 原始碼 (1.0.5; 預覽轉檔文字 before) shows the text rendition inside the page.
  await frame.dom(`[...document.querySelectorAll('#raw-list [data-preview]')][0].click()`);
  await click('#preview-mode-source');
  await ready(`${text('#raw-preview pre')}.startsWith('Synthetic text rendition of')`);
  await screenshot('4-stage-raw');
  // Drawing the screen again shows the same preview without a new raw-text job (OEP allows 20 jobs a minute).
  const rawTextJobs = () => fake<number>(`fake.calls.filter(call => call.method === 'jobs.start' && call.params.input.op === 'raw-text').length`);
  assert.equal(await rawTextJobs(), 1);
  await fake(`fake.picks.push({ names: ['later.pdf'] })`);
  await click('#raw-files');
  await ready(`${text('#raw-picked')} === '1 個檔案'`);
  await click('#raw-clear');
  await ready(`${text('#raw-picked')} === '尚未選擇' || !document.querySelector('#raw-clear')`);
  await ready(`${text('#raw-preview pre')}.startsWith('Synthetic text rendition of')`);
  assert.equal(await rawTextJobs(), 1);

  // Stage 2 with Claude Code: one helper run per pending raw file; the cards are checked and merged in the same run.
  await tab('settings');
  await choose('#settings-processor', 'claude-code');
  await tab('ingest');
  assert.equal(await read('#ingest-processor'), '處理方式：Claude Code 到設定更改');
  await click('#run-ingest');
  await ready(`document.querySelector('#tab-merge-button').dataset.state === 'done'`, 30_000);
  assert.equal(await stageState('ingest'), 'done');
  assert.match(await read('#tab-ingest-button'), /2 張卡片/);
  assert.match(await read('#tab-merge-button'), /2 接受 · 1 退回/);
  type Inputs = { repo?: { id: string; paths: string[] }; outputs?: ({ handle: string; paths: string[] } | string)[] };
  const runs = await fake<{ helper: string; prompt: string; inputs: Inputs }[]>(`fake.calls.filter(call => call.method === 'helpers.run').map(call => call.params)`);
  assert.equal(runs.length, 3);
  for (const run of runs) {
    assert.equal(run.helper, 'claude-code');
    assert.equal(run.prompt, 'Synthetic runner prompt', 'a task without its own prompt uses next.helperPrompt');
    assert.deepEqual(run.inputs.repo?.paths, ['skill/SKILL.md']);
    assert.ok(run.inputs.outputs?.some(item => typeof item === 'object' && item.handle.startsWith('out-job-') && item.paths.length === 1), JSON.stringify(run.inputs));
  }
  await ready(`${text('#cards-list-title')} === '卡片（5）'`);
  await screenshot('5-stage-ingest');
  // Stage 1 is listed again after stage 2: every raw file is now made into cards (no stale 還沒做成卡片).
  await tab('raw');
  await ready(`Boolean(document.querySelector('#raw-list')) && !${text('#raw-list')}.includes('還沒做成卡片')`);
  assert.match(await read('#raw-list'), /已做成卡片/);

  // Stage 3 shows the check results and 撤銷上一次 (asks first, then reverts HEAD; after that it says why not).
  await tab('merge');
  await ready(`${text('#last-line')}.startsWith('上一次：2 張接受，1 張退回')`);
  assert.equal(await frame.dom('document.querySelector("#rejected").hidden'), false);
  assert.equal(await frame.dom(`[...document.querySelectorAll('#rejected li')].map(item => item.textContent).join('|')`), '✗bad-c.md缺少必填標籤 topic');
  await click('#undo');
  await ready(`document.querySelector('#undo-confirm')?.open`);
  assert.equal(await read('#undo-confirm p'), '上一次加入的 2 張卡片和它們的原始資料會移除。');
  await click('#undo-confirm-yes');
  await ready(`${text('#last-line')} === '已撤銷上一次匯入。'`);
  await idle();
  assert.equal(await frame.dom('document.querySelector("#undo").disabled'), true);
  assert.equal(await read('#undo-reason'), '已經撤銷過了。只能撤銷最後一次匯入。');
  assert.equal(await fake(`fake.head('example-instruments').kind`), 'undo');
  await screenshot('6-stage-merge');
});

test('全部自動執行 runs every stage in order; a failed stage keeps what the earlier stages did', async () => {
  await open();
  await openKb('Example instruments');
  await fake(`fake.picks.push({ names: ['manual-m.pdf'] })`);
  await click('#raw-files');
  await click('#run-all');
  await ready(`${text('#kb-note')} === '全部階段都完成了。'`, 30_000);
  for (const name of ['raw', 'ingest', 'merge', 'edition']) assert.equal(await stageState(name), 'done', name);
  assert.ok(await fake(`fake.calls.some(call => call.method === 'jobs.start' && call.params.input.op === 'verify')`));
  await tab('edition');
  await ready(`${text('#cards-title')} === '4 張卡片 · 3 份原始資料'`);
  assert.match(await read('#edition-line'), /^版本：.* · 4 張卡片 · 3 份原始資料$/);
  await screenshot('7-run-all');

  // With nothing picked, stage 1 is skipped (略過); a failing stage 2 stops the run and is marked, stage 1 keeps its state.
  await fake(`fake.picks.push({ names: ['manual-n.pdf'] })`);
  await tab('raw');
  await click('#raw-files');
  await click('#run-raw');
  await ready(`document.querySelector('#tab-raw-button').dataset.state === 'done'`, 30_000);
  await fake(`fake.jobFailure = { op: 'generate', code: 'model-unavailable' }`);
  await click('#run-all');
  // This test starts more than 20 jobs in a minute: OEP's bridge makes the page wait (等候中) for a free slot.
  await ready(`document.querySelector('#tab-ingest-button').dataset.state === 'failed'`, 90_000);
  assert.equal(await stageState('raw'), 'skipped');
  assert.equal(await stageState('merge'), 'idle');
  assert.match(await read('#tab-ingest-button'), /未完成/);
  assert.ok((await read('#kb-error')).length > 0);
  assert.doesNotMatch(await read('#kb-error'), /model-unavailable|\{/);
});

test('全部自動執行 stops at stage 3 when every new card is refused, and says why in plain words', async () => {
  await open();
  await openKb('Example instruments');
  await fake(`fake.picks.push({ names: ['bad-x.pdf'] })`);
  await click('#raw-files');
  await click('#run-all');
  await ready(`document.querySelector('#tab-merge-button').dataset.state === 'failed' && document.querySelector('#progress')?.hidden !== false`, 30_000);
  assert.equal(await stageState('raw'), 'done');
  assert.equal(await stageState('ingest'), 'done');
  assert.equal(await stageState('edition'), 'idle');
  assert.match(await read('#tab-merge-button'), /未完成 · 0 接受 · 1 退回/);
  assert.equal(await read('#kb-error'), '這次做出的卡片都沒有通過檢查，知識庫沒有改變。請到「建立關聯資料庫」看退回原因，修改 Skill 或原始資料後再執行。');
  assert.notEqual(await read('#kb-note'), '全部階段都完成了。');
  assert.ok(!await fake(`fake.calls.some(call => call.method === 'jobs.start' && call.params.input.op === 'verify')`), 'stage 3 did not run');
  await tab('merge');
  assert.equal(await frame.dom(`[...document.querySelectorAll('#rejected li')].map(item => item.textContent).join('|')`), '✗bad-x.md缺少必填標籤 topic');
});

test('← 知識庫 during a run: the list stays on screen when the run ends', async () => {
  await open();
  await openKb('Example instruments');
  await fake(`fake.jobDelay = 400`);
  await fake(`fake.picks.push({ names: ['manual-r.pdf'] })`);
  await click('#raw-files');
  await click('#run-raw');
  await ready(`document.querySelector('#progress')?.hidden === false`);
  await click('#back');
  await ready(`[...document.querySelectorAll('#kb-rows tr')].length === 2`);
  await fake(`fake.jobDelay = 60`);
  // Give the cancelled run, its follow-up loads and any late answer time to arrive.
  await delay(2500);
  assert.ok(await frame.dom(`Boolean(document.querySelector('#kb-rows')) && !document.querySelector('#kb-title')`), 'the list is still shown');
  // The knowledge base opens again with fresh lists.
  await openKb('Example instruments');
  await ready(`Boolean(document.querySelector('#raw-list'))`);
});

test('選用: an unticked raw file is not made into cards; an unticked card leaves the knowledge base agents read', async () => {
  await open();
  await openKb('Example instruments');
  await tab('ingest');
  await ready(`Boolean(document.querySelector('#cards-list'))`);
  assert.equal(await frame.dom('document.querySelector("#cards-save").disabled'), true);
  await frame.dom(`document.querySelector('#cards-list input[data-key="x200-safety-notes"]').click()`);
  await ready(`${text('#cards-save')} === '儲存選用（1 項變更）'`);
  await click('#cards-save');
  await ready(`${text('#kb-note')} === '已儲存選用，知識庫已更新。'`, 30_000);
  const select = await fake<{ cards: Record<string, boolean> }>(`fake.calls.filter(call => call.method === 'jobs.start' && call.params.input.op === 'select').at(-1).params.input`);
  assert.deepEqual(select.cards, { 'x200-safety-notes': false });
  assert.equal(await fake(`fake.head('example-instruments').kind`), 'settings');
  await ready(`document.querySelector('#cards-list input[data-key="x200-safety-notes"]')?.checked === false`);
  await tab('edition');
  await ready(`${text('#cards-title')} === '2 張卡片 · 2 份原始資料'`);
  assert.ok(!(await read('#card-list')).includes('X200 safety notes'));
  // The card stays readable from stage 2 and says it is not in use.
  await tab('ingest');
  await click('#cards-list [data-card="x200-safety-notes"]');
  await ready(`Boolean(document.querySelector('#card-unused'))`);
  assert.equal(await read('#card-unused'), '這張卡片沒有選用，不在 AI 助手查詢的知識庫中。');
  await frame.dom(`document.querySelector('#card-panel').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await screenshot('8-select');
  // An unticked raw file is left for stage 2.
  await fake(`fake.picks.push({ names: ['manual-s.pdf'] })`);
  await tab('raw');
  await click('#raw-files');
  await click('#run-raw');
  await ready(`${text('#raw-list-title')} === '知識庫裡的原始資料（3）'`, 30_000);
  await frame.dom(`[...document.querySelectorAll('#raw-list .select-row')].find(row => row.textContent.includes('manual-s')).querySelector('input').click()`);
  await click('#raw-save');
  await ready(`${text('#kb-note')} === '已儲存選用，知識庫已更新。'`, 30_000);
  await tab('ingest');
  await click('#run-ingest');
  await ready(`${text('#kb-note')} === '沒有新的原始資料需要擷取。'`, 30_000);
  assert.match(await read('#tab-ingest-button'), /沒有新的原始資料/);
});

test('helper readiness: probe-timeout and probe-failed say why, and 重新檢查 checks again', async () => {
  await open();
  await openKb('Example instruments');
  await tab('settings');
  await choose('#settings-processor', 'codex');
  await ready(`${text('#processor-state')}.startsWith('Codex 還不能用：檢查逾時。')`);
  assert.match(await read('#settings-processor option[value=codex]'), /還不能用/);
  await tab('ingest');
  await ready(`document.querySelector('#run-ingest').disabled && ${text('#run-ingest-reason')} === '請換一個處理方式，或先讓它可以使用。'`);
  await screenshot('9-helper-not-ready');
  await fake(`fake.recheck.codex = { ready: false, reason: 'probe-failed' }`);
  await click('#helper-recheck');
  await ready(`${text('#processor-state')}.startsWith('Codex 還不能用：檢查失敗。')`);
  assert.ok(await fake(`fake.calls.some(call => call.method === 'helpers.list' && call.params.recheck === true)`));
  await fake(`fake.recheck.codex = { ready: true }`);
  await click('#helper-recheck');
  await ready(`!document.querySelector('#processor-state') && !document.querySelector('#run-ingest').disabled`);
  // A helper that stops being ready during the run gets its own message, and nothing changes.
  await fake(`fake.picks.push({ names: ['manual-z.pdf'] })`);
  await tab('raw');
  await click('#raw-files');
  await click('#run-raw');
  await ready(`document.querySelector('#tab-raw-button').dataset.state === 'done'`, 30_000);
  const before = await fake<string>(`fake.head('example-instruments').id`);
  await fake(`fake.helperFailure = { code: 'helper-failed', params: { helper: 'codex', failure: 'unavailable', reason: 'signed-out' } }`);
  await tab('ingest');
  await click('#run-ingest');
  await ready(`${text('#kb-error')}.startsWith('Codex 還不能用：尚未登入。知識庫沒有改變。')`, 30_000);
  assert.ok(await frame.dom(`Boolean(document.querySelector('#error-recheck'))`));
  assert.equal(await stageState('ingest'), 'failed');
  assert.equal(await fake(`fake.head('example-instruments').id`), before);
});

test('stage 3 imports ready cards (stages 1 and 2 show 略過) and checks every card again', async () => {
  await open();
  await openKb('Example instruments');
  await tab('merge');
  await fake(`fake.picks.push({ names: ['x300-overview.md', 'bad-d.md', 'orphan-e.md', 'weird-f.md'] }, { folder: 'raw', names: ['x300-manual.pdf'], count: 1 })`);
  await click('#cards-files');
  await click('#cards-folder');
  await ready(`${text('#cards-picked')} === '4 個檔案、1 個資料夾'`);
  await click('#run-import');
  await ready(`${text('#last-line')}.startsWith('上一次：1 張接受，3 張退回')`, 30_000);
  assert.equal(await stageState('raw'), 'skipped');
  assert.equal(await stageState('ingest'), 'skipped');
  assert.equal(await stageState('merge'), 'done');
  assert.match(await read('#tab-raw-button'), /略過/);
  // The reasons show right after the run; 收起退回原因 hides them.
  assert.equal(await frame.dom('document.querySelector("#rejected").hidden'), false);
  const reasons = await frame.dom<string[]>(`[...document.querySelectorAll('#rejected .reason')].map(item => item.textContent)`);
  assert.equal(reasons[0], '缺少必填標籤 topic');
  assert.match(reasons[1], /^引用的原始資料（SHA-256 [0-9a-f]{4}…）不在這次的檔案裡$/);
  assert.equal(reasons[2], 'Synthetic worker reason');
  assert.equal(await fake(`fake.calls.filter(call => call.method === 'helpers.run').length`), 0);
  assert.equal(await frame.dom('document.querySelector("#undo").disabled'), false);
  // 執行此階段: every card is checked again, then the database is rebuilt.
  await click('#run-merge');
  await ready(`${text('#verify-line')}.includes('檢查 4 張：4 張通過，0 張不通過。')`, 30_000);
  assert.ok(await fake(`fake.calls.some(call => call.method === 'jobs.start' && call.params.input.op === 'index')`));
  await screenshot('10-stage-merge-import');
  // A rebuild that fails shows why and reads no index afterwards.
  await idle();
  const browses = () => fake<number>(`fake.calls.filter(call => call.method === 'jobs.start' && call.params.input.op === 'browse').length`);
  const before = await browses();
  await fake(`fake.jobFailure = { op: 'index', code: 'model-unavailable' }`);
  await click('#run-merge');
  await ready(`document.querySelector('#tab-merge-button').dataset.state === 'failed'`, 30_000);
  await idle();
  assert.equal(await read('#kb-error'), 'Gateway 模型沒有回應。知識庫沒有改變。');
  assert.equal(await browses(), before);
  // ④ 執行此階段 starts without the earlier message.
  await tab('edition');
  await click('#run-edition');
  await ready(`document.querySelector('#tab-edition-button').dataset.state === 'done'`, 30_000);
  assert.equal(await frame.dom(`document.querySelector('#kb-error').hidden`), true);
});

test('更換 Skill (設定) redoes the cards in one run, lists removed imported cards and then disables undo', async () => {
  await open();
  await openKb('Example instruments');
  await tab('settings');
  assert.equal(await read('#settings-skill-name'), '目前：example-instrument-specs');
  await click('#settings-skill');
  await ready(`document.querySelector('#skill-dialog')?.open`);
  assert.match(await read('#skill-dialog'), /更換後不能撤銷/);
  await fake(`fake.picks.push({ names: ['SKILL-v2.md'] })`);
  await click('#skill-choose');
  await ready(`${text('#skill-state')} === '已選擇：SKILL-v2.md' && !document.querySelector('#skill-submit').disabled`);
  await screenshot('11-change-skill');
  await click('#skill-submit');
  await ready(`${text('#kb-skill')} === 'Skill：skill-v2'`, 30_000);
  await tab('merge');
  await ready(`${text('#last-line')}.startsWith('已更換 Skill：2 張重新產生，0 張退回，移除 1 張匯入的卡片')`);
  assert.equal(await read('#removed p'), '這 1 張匯入的卡片不符合新的 Skill，已移除。請修正後再匯入：');
  assert.equal(await frame.dom(`[...document.querySelectorAll('#removed li')].map(item => item.textContent).join('|')`),
    '✗X200 safety notes (x200-safety-notes)標籤 topic 不能是「safety」');
  assert.equal(await frame.dom('document.querySelector("#undo").disabled'), true);
  assert.equal(await read('#undo-reason'), '更換 Skill 之後不能撤銷。要改回來，請再選一次舊的 Skill。');
  assert.equal(await fake(`fake.head('example-instruments').kind`), 'skill');
});

test('設定 keeps every configuration: name and about (給 AI), processor per knowledge base, auto-push only when linked', async () => {
  await open();
  await openKb('Example instruments');
  await tab('settings');
  assert.equal(await frame.dom('document.querySelector("#settings-autopush").disabled'), true);
  assert.equal(await read('#settings-autopush-hint'), '這個知識庫只存在這台電腦，沒有連到知識服務，所以不會推送。');
  await type('#settings-title', 'Example instruments v2');
  await type('#settings-about', 'Synthetic specifications');
  await click('#settings-save');
  // While the names are saved nothing else may start (busy covers the save).
  assert.equal(await frame.dom(`document.querySelector('#run-all').disabled && document.querySelector('#settings-save').disabled`), true);
  await ready(`${text('#settings-state')} === '已儲存。' && ${text('#kb-title')} === 'Example instruments v2'`, 30_000);
  assert.deepEqual(await fake(`fake.calls.filter(call => call.method === 'repo.update').at(-1).params`),
    { id: 'example-instruments', title: 'Example instruments v2', about: 'Synthetic specifications' });
  assert.equal(await fake(`fake.head('example-instruments').kind`), 'settings');
  await choose('#settings-processor', 'claude-code');
  assert.deepEqual(await unlabelled(), []);
  await screenshot('12-settings');
  // The processor is remembered for this knowledge base only (viewer value 'settings').
  await click('#back');
  await openKb('Example instruments v2');
  await tab('ingest');
  assert.equal(await read('#ingest-processor'), '處理方式：Claude Code 到設定更改');
  await click('#back');
  await openKb('Example procedures');
  await tab('ingest');
  assert.equal(await read('#ingest-processor'), '處理方式：Gateway 模型 到設定更改');
});

test('the card panel: Markdown sections, tag and relation chips, the raw text side by side with the quote marked', async () => {
  await open();
  await openKb('Example instruments');
  await tab('edition');
  await ready(`Boolean(document.querySelector('#card-list'))`);
  await frame.dom(`document.querySelector('#card-list [data-card="x100-calibration-interval"]').focus()`);
  await click('#card-list [data-card="x100-calibration-interval"]');
  await ready(`${text('#card-panel-title')} === 'X100 calibration interval'`);
  const panel = await read('#card-panel');
  for (const part of ['x100-calibration-interval', 'part-of →', 'x100-accessories（尚未匯入）', '摘要', '依據', 'Specifications', 'p. 12'])
    assert.ok(panel.includes(part), part + ' in ' + panel);
  assert.deepEqual(await frame.dom<string[]>(`[...document.querySelectorAll('#card-tags li')].map(item => item.textContent)`), ['product: X100', 'topic: calibration']);
  // Markdown: the table is a table and the quote a blockquote, built as DOM nodes.
  assert.equal(await frame.dom(`document.querySelectorAll('#card-panel .markdown table td').length`), 2);
  assert.equal(await frame.dom(`document.querySelector('#card-panel .markdown blockquote')?.textContent`), 'Synthetic quoted passage. [raw 1, p. 1]');
  assert.deepEqual(await unlabelled(), []);
  await click('#card-raw [data-side]');
  await ready(`${text('#card-side mark')} === 'Synthetic quoted passage.'`);
  assert.ok(await frame.dom(`document.querySelector('#card-panel').classList.contains('wide')`));
  await screenshot('13-card-side-by-side');
  const quotes = await fake<{ quotes: string[] }>(`fake.calls.filter(call => call.method === 'jobs.start' && call.params.input.op === 'raw-text').at(-1).params.input`);
  assert.deepEqual(quotes.quotes, ['Synthetic quoted passage.']);
  // Overlapping, nested or out-of-range marks never repeat or lose text.
  await click('#card-side-close');
  await fake(`fake.rawMarks = [[0, 10], [5, 20], [8, 9], [200, 999]]`);
  await click('#card-raw [data-side]');
  await ready(`document.querySelectorAll('#card-side mark').length === 2`);
  assert.equal(await read('#card-side pre'), 'Synthetic text rendition of x100-user-manual.pdf.\n\nPage 1\nSynthetic quoted passage. More synthetic text follows here.\n');
  assert.deepEqual(await frame.dom<string[]>(`[...document.querySelectorAll('#card-side mark')].map(item => item.textContent)`), ['Synthetic ', 'text rendi']);
  await fake(`fake.rawMarks = null`);
  await click('#card-raw [data-path]');
  const opened = await fake<{ target: string; id: string; path: string }>(`fake.opened.at(-1)`);
  assert.equal(opened.target, 'repo-file');
  assert.match(opened.path, /^raw\/[0-9a-f]{12}-x100-user-manual\.pdf$/);
  // A relation chip opens the related card in the same panel.
  await frame.dom(`[...document.querySelectorAll('#card-relations button')][0].click()`);
  await ready(`${text('#card-panel-title')} === 'X100 front panel overview'`);
  await frame.dom(`document.querySelector('#card-panel').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await ready(`!document.querySelector('#card-panel') && document.activeElement?.dataset.card === 'x100-calibration-interval'`);
  // Stage 4 filters by relation: the cards related to one card.
  await click('#card-list [data-related="x100-calibration-interval"]');
  await ready(`Boolean(document.querySelector('#related-filter')) && document.querySelectorAll('#card-list .browse-row').length === 1`);
  assert.match(await read('#card-list'), /X100 front panel overview/);
  await click('#related-clear');
  await ready(`document.querySelectorAll('#card-list .browse-row').length === 3`);
});

test('推送: refusals in plain words with 重試推送, auto-push after a stage, 取得更新, and the undo reason after it', async () => {
  await open();
  await openKb('Example procedures');
  await tab('merge');
  assert.equal(await frame.dom('document.querySelector("#undo").disabled'), true);
  assert.equal(await read('#undo-reason'), '只能撤銷這台電腦最後一次的匯入。');
  await tab('push');
  assert.equal(await read('#push-last'), '還沒有推送過。');
  await fake(`fake.remoteRefusal = { code: 'service-refused', params: { reason: 'too-large', limit: 99614720 } }`);
  await click('#run-push');
  await ready(`${text('#push-error')}.includes('這次推送超過知識服務一次能接收的大小（95 MB）。')`);
  assert.ok(await frame.dom(`Boolean(document.querySelector('#push-retry'))`));
  assert.equal(await stageState('push'), 'failed');
  await screenshot('14-push-too-large');
  await fake(`fake.remoteRefusal = { code: 'service-unavailable', params: { issue: 'service-protocol' } }`);
  await click('#push-retry');
  await ready(`${text('#push-error')}.includes('公司知識服務的版本較舊，需要管理員更新後才能使用這個功能。存在『這台電腦』的知識庫不受影響。')`);
  await fake(`fake.remoteRefusal = { code: 'service-unreachable' }`);
  await click('#push-retry');
  await ready(`${text('#push-error')}.includes('連不上知識服務。')`);
  await click('#push-retry');
  await ready(`${text('#kb-note')}.startsWith('已推送到知識服務')`);
  assert.equal(await stageState('push'), 'done');
  assert.match(await read('#push-last'), /成功/);

  // After a stage that commits, a linked knowledge base pushes by itself; a failed push keeps the local result.
  // Signed out: 連線 asks for the service address, signs in and pushes.
  await fake(`fake.service.state = 'signed-out'`);
  await fake(`fake.picks.push({ names: ['manual-p.pdf'] })`);
  await tab('raw');
  await click('#raw-files');
  await click('#run-raw');
  await ready(`${text('#push-error')}.startsWith('結果已存在這台電腦，但沒有推送到知識服務：尚未連上知識服務。')`, 30_000);
  assert.equal(await stageState('raw'), 'done');
  assert.equal(await fake(`fake.head('example-procedures').kind`), 'import');
  assert.ok(await frame.dom(`Boolean(document.querySelector('#push-retry'))`));
  await click('#push-connect');
  await ready(`Boolean(document.querySelector('#connect-dialog #service-url'))`);
  await frame.dom(`document.querySelector('#service-url').value = 'https://knowledge.example.com'`);
  await click('#service-connect');
  await ready(`${text('#kb-note')}.startsWith('已推送到知識服務') && document.querySelector('#push-error').hidden`, 30_000);
  assert.ok(await fake(`fake.calls.some(call => call.method === 'repo.service' && call.params.action === 'connect' && call.params.url === 'https://knowledge.example.com')`));
  assert.equal(await stageState('push'), 'done');
  // 跑完自動推送 off: no push after a stage.
  await tab('settings');
  await frame.dom(`document.querySelector('#settings-autopush').click()`);
  const pushes = await fake<number>(`fake.calls.filter(call => call.method === 'repo.remote' && call.params.action === 'push').length`);
  await fake(`fake.picks.push({ names: ['manual-q2.pdf'] })`);
  await tab('raw');
  await click('#raw-files');
  await click('#run-raw');
  await ready(`${text('#kb-note')}.startsWith('已存入 1 個檔案')`, 30_000);
  assert.equal(await fake(`fake.calls.filter(call => call.method === 'repo.remote' && call.params.action === 'push').length`), pushes);
  await tab('push');
  assert.equal(await read('#push-mode'), '「跑完自動推送」已關閉：請按「執行此階段」推送。');
  // The service has changes this computer lacks: 取得更新 next to 重試推送.
  await fake(`fake.remoteRefusal = { code: 'service-refused', params: { reason: 'non-fast-forward' } }`);
  await click('#run-push');
  await ready(`${text('#push-error')}.includes('知識服務上有這台電腦還沒有的變更。')`, 30_000);
  await click('#push-pull');
  await ready(`${text('#kb-note')} === '已從知識服務取得更新。'`, 30_000);
  assert.equal(await frame.dom(`document.querySelector('#push-error').hidden`), true);
  await idle();
  await tab('merge');
  assert.equal(await read('#undo-reason'), '取得更新之後不能撤銷。');
});

test('manual edits in the folder refuse a stage and can be discarded after a confirmation', async () => {
  await open();
  await openKb('Example instruments');
  await fake(`fake.kb('example-instruments').dirty = true`);
  await fake(`fake.picks.push({ names: ['manual-q.pdf'] })`);
  await click('#raw-files');
  await click('#run-raw');
  await ready(`${text('#kb-error')}.startsWith('有人在資料夾裡手動改過檔案，所以這次沒有執行。')`, 30_000);
  assert.equal(await stageState('raw'), 'failed');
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
  await screenshot('15-clone-dialog-en');
  await click('#clone-list button[data-repository="svc-example-manuals"]');
  await ready(`${text('#kb-title')} === 'Example manuals' && Boolean(document.querySelector('#raw-list'))`, 30_000);
  assert.ok(await fake(`fake.calls.some(call => call.method === 'jobs.start' && call.params.input.op === 'index')`));
  assert.equal(await read('#raw-title'), 'Add raw data');
  assert.equal(await read('#run-all'), 'Run all stages');
  await tab('merge');
  await ready(`${text('#undo-reason')} === 'Only the latest import made on this computer can be undone.'`);
  assert.deepEqual(await unlabelled(), []);
  await screenshot('15-kb-en');
});

test('keyboard: the new-KB dialog, the stage row and help work without a mouse', async () => {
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
  await frame.dom(`document.querySelector('#tab-raw-button').focus()`);
  await frame.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
  await ready(`document.activeElement?.id === 'tab-ingest-button' && document.activeElement.getAttribute('aria-selected') === 'true'`);
  await frame.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 });
  await frame.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 });
  await ready(`document.activeElement?.id === 'tab-settings-button'`);
  await click('#help');
  await ready(`document.querySelector('#help-dialog')?.open && document.activeElement?.id === 'help-close'`);
  assert.match(await read('#help-scans'), /請先把圖片轉成 PNG 或 JPEG/);
  assert.match(await read('#help-start'), /全部自動執行/);
  await screenshot('16-help');
});

// ---- Knowledge 1.0.3 ----

test('stage 2: raw data the AI makes no card from is a failed stage that stops 全部自動執行 (1.0.3 item B)', async () => {
  await open();
  await openKb('Example instruments');
  await fake(`fake.picks.push({ names: ['empty-notes.pdf'] })`);
  await click('#raw-files');
  await click('#run-all');
  await ready(`document.querySelector('#tab-ingest-button').dataset.state === 'failed' && document.querySelector('#progress')?.hidden !== false`, 30_000);
  assert.equal(await stageState('raw'), 'done');
  assert.equal(await stageState('merge'), 'idle');
  assert.equal(await stageState('edition'), 'idle');
  // 1.0.6: the plain reason, the per-file result and one click to the built-in general Skill.
  assert.equal(await read('#kb-error'), 'AI 認為這些原始資料裡沒有 Skill 要的內容。 改用內建通用 Skill 重新擷取');
  assert.notEqual(await read('#kb-note'), '全部階段都完成了。');
  assert.ok(!await fake(`fake.calls.some(call => call.method === 'jobs.start' && call.params.input.op === 'verify')`), 'stage 3 did not run');
  await tab('ingest');
  assert.equal(await read('#ingest-counts'), '0 張卡片接受 · 0 張退回 · 1 個檔案沒有內容');
  assert.equal(await read('#ingest-files'), 'empty-notes.pdf · 沒有 Skill 要的內容');
  await screenshot('E1-stage2-all-empty');
  // 改用內建通用 Skill 重新擷取 runs 更換 Skill with nothing picked: the built-in Skill makes the card.
  await click('#error-builtin');
  await ready(`document.querySelector('#tab-ingest-button').dataset.state === 'done' && !document.querySelector('#kb-error')?.textContent`, 30_000);
  const change = await fake<{ input: { kind: string }; picks: unknown[] }>(`fake.calls.filter(call => call.method === 'jobs.start' && call.params.input.kind === 'skill').at(-1).params`);
  assert.deepEqual(change.picks, []);
  assert.equal(await fake(`fake.kb('example-instruments').skill.name`), 'General (built-in)');
  assert.match(await read('#ingest-files'), /empty-notes.pdf · 1 張卡片/);
  // With nothing pending, stage 2 says so and is done.
  await click('#run-ingest');
  await ready(`${text('#kb-note')} === '沒有新的原始資料需要擷取。'`, 30_000);
  assert.equal(await stageState('ingest'), 'done');
});

// Synthetic question sets, put into the fake knowledge base directly so a test stays under OEP's 20 jobs a minute.
const questionSet = [
  { id: 'q-1', query: 'What is the X100 calibration interval?', answer: '18 months', class: 'answerable', evidence: ['x100-calibration-interval'] },
  { id: 'q-2', query: 'Which product has a front panel overview?', answer: null, class: 'answerable', evidence: [] },
  { id: 'q-3', query: 'What is the X900 battery life?', answer: null, class: 'no-evidence', evidence: [] },
  { id: 'q-4', query: 'Please fail this question', answer: null, class: 'answerable', evidence: [] },
];
const seedQuestions = (questions: unknown[], kb = 'example-instruments') =>
  fake(`fake.repos.get(${q(kb)}).questions = ${JSON.stringify(questions)}`);
const outcomes = () => frame.dom<string[]>(`[...document.querySelectorAll('#test-result-list > li')].map(item => item.dataset.outcome)`);

test('stage 5 測試: write, edit, delete, import and export a question set', async () => {
  await open();
  await openKb('Example instruments');
  await tab('test');
  await ready(`Boolean(document.querySelector('#questions-empty'))`);
  assert.match(await read('#tab-test-button'), /^5測試0 題$/);
  assert.equal(await frame.dom('document.querySelector("#run-test").disabled'), true);
  assert.equal(await read('#run-test-reason'), '題庫是空的，請先新增或匯入題目。');

  // A question with an expected answer and an expected card picked from a title search.
  await click('#question-new');
  await type('#question-query', 'What is the X100 calibration interval?');
  await type('#question-answer', '18 months');
  await type('#question-card-search', 'calibration');
  await click('#question-card-find');
  await click('[data-pick="x100-calibration-interval"]');
  await ready(`${text('#question-cards')}.includes('x100-calibration-interval')`);
  await click('#question-save');
  await ready(`document.querySelectorAll('#question-list li').length === 1 && ${text('#questions-note')} === '題目已儲存。'`, 30_000);
  await idle();
  const stored = await fake<{ query: string; answer: string; class: string; evidence: string[] }[]>(`fake.repos.get('example-instruments').questions`);
  assert.deepEqual(stored.map(({ query, answer, class: kind, evidence }) => ({ query, answer, kind, evidence })),
    [{ query: 'What is the X100 calibration interval?', answer: '18 months', kind: 'answerable', evidence: ['x100-calibration-interval'] }]);
  assert.equal(await fake(`fake.repos.get('example-instruments').commits.at(-1).kind`), 'settings', 'questions.json is committed with the knowledge base');
  // An empty question is not saved; the editor says why.
  await click('#question-new');
  await click('#question-save');
  await ready(`${text('#question-state')} === '請輸入問題。'`);
  await click('#question-cancel');

  // Import: lenient (unreadable lines are counted); a question already in the set is not added twice.
  await fake(`fake.picks.push({ names: ['broken-set.csv'] })`);
  await click('#questions-import');
  await ready(`${text('#questions-note')}.startsWith('已加入 2 題。') && document.querySelectorAll('#question-list li').length === 3`, 30_000);
  assert.match(await read('#questions-note'), /有 2 筆內容讀不出來，已略過。/);
  await idle();
  assert.deepEqual(await unlabelled(), []);
  // Saving commits questions.json; the worker carries the index over to the new HEAD, so nothing is rebuilt (1.0.4).
  await ready(`Boolean(document.querySelector('#test-history-none')) && document.querySelector('#run-test')?.disabled === false`, 30_000);
  assert.equal(await fake(`fake.calls.filter(call => call.method === 'jobs.start' && call.params.input.op === 'index').length`), 0,
    'a question edit rebuilds no index');
  assert.equal(await fake(`fake.repos.get('example-instruments').indexHead === fake.repos.get('example-instruments').commits.at(-1).id`), true);
  await delay(500);
  await idle();
  await screenshot('17-stage-test-questions');

  // Export in the legacy question-set format, and as CSV.
  await click('#questions-export-json');
  await ready(`true`);
  const exported = await fake<{ name: string; text: string }>(`fake.downloads.at(-1)`);
  assert.equal(exported.name, 'example-instruments-questions.json');
  assert.deepEqual(Object.keys(JSON.parse(exported.text)[0]), ['id', 'query', 'answer', 'class', 'evidence']);
  await click('#questions-export-csv');
  await ready(`true`);
  const csv = await fake<{ name: string; text: string; head: number[] }>(`fake.downloads.at(-1)`);
  assert.equal(csv.name, 'example-instruments-questions.csv');
  assert.deepEqual(csv.head, [0xef, 0xbb, 0xbf], 'a UTF-8 BOM, so Excel reads the Chinese text');
  assert.match(csv.text, /^question,answer,cards,type\r\n/);

  // Edit and delete.
  await click('#question-list li:first-child [data-edit]');
  await ready(`document.querySelector('#question-query')?.value === 'What is the X100 calibration interval?'`);
  await choose('#question-type', 'conflict');
  await click('#question-save');
  await ready(`!document.querySelector('#question-editor') && ${text('#question-list li:first-child')}.includes('資料互相矛盾')`, 30_000);
  await idle();
  await click('#question-list li:last-child [data-delete]');
  await ready(`document.querySelectorAll('#question-list li').length === 2 && ${text('#questions-note')} === '題目已刪除。'`, 30_000);
});

test('stage 5 測試: one button runs every question, a failed one does not stop the others, cited cards open, the history keeps the score', async () => {
  await open();
  await seedQuestions(questionSet);
  await openKb('Example instruments');
  await tab('test');
  await ready(`document.querySelectorAll('#question-list li').length === 4`);
  assert.equal(await read('#test-processor'), '回答與判斷：Gateway 模型 到設定更改');
  await click('#run-test');
  await ready(`document.querySelector('#tab-test-button').dataset.state === 'done' && document.querySelector('#progress')?.hidden !== false`, 60_000);
  assert.equal(await read('#test-summary'), '4 題中 3 題符合 · 1 題無法完成');
  assert.match(await read('#tab-test-button'), /完成 · 3\/4 符合/);
  assert.deepEqual(await outcomes(), ['match', 'match', 'match', 'failed']);
  const failed = await read('#test-result-list > li[data-outcome="failed"]');
  assert.doesNotMatch(failed, /model-unavailable|\{|\}/);
  const first = await read('#test-result-list > li:first-child');
  assert.match(first, /預期卡片：都有引用/);
  assert.match(first, /答案判斷：一致/);
  assert.match(await read('#test-history-list li'), /4 題中 3 題符合/);
  const asks = await fake<{ processor: string }[]>(`fake.calls.filter(call => call.method === 'jobs.start' && call.params.input.op === 'ask').map(call => call.params.input)`);
  assert.equal(asks.length, 4);
  assert.ok(asks.every(input => input.processor === 'gateway'));
  // Cited cards open the card panel.
  await frame.dom(`document.querySelector('#test-result-list > li:first-child details').open = true`);
  await click('#test-result-list > li:first-child [data-card="x100-calibration-interval"]');
  await ready(`${text('#card-panel-title')} === 'X100 calibration interval'`);
  await screenshot('18-stage-test-results');
  await frame.dom(`document.querySelector('#card-close').click()`);
  assert.deepEqual(await unlabelled(), []);

  // The same tab in English.
  await browser.evaluate(`(() => { const select = document.querySelector('#locale'); select.value = 'en'; select.dispatchEvent(new Event('change')); })()`);
  await ready(`${text('#test-title')} === 'Test' && ${text('#test-summary')} === '3 of 4 questions match · 1 not completed'`);
  await screenshot('19-stage-test-en');
});

test('stage 5 測試 with Claude Code: answers and judgements are helper runs; cancel keeps the finished questions', async () => {
  await open();
  await seedQuestions(questionSet.slice(0, 3));
  await openKb('Example instruments');
  await tab('settings');
  await choose('#settings-processor', 'claude-code');
  await tab('test');
  await ready(`document.querySelectorAll('#question-list li').length === 3`);
  await click('#run-test');
  await ready(`document.querySelector('#tab-test-button').dataset.state === 'done' && document.querySelector('#progress')?.hidden !== false`, 60_000);
  assert.equal(await read('#test-summary'), '3 題中 3 題符合');
  const helperRuns = await fake<{ helper: string; prompt: string }[]>(`fake.calls.filter(call => call.method === 'helpers.run').map(call => call.params)`);
  assert.equal(helperRuns.length, 3);
  assert.ok(helperRuns.every(item => item.helper === 'claude-code' && item.prompt === 'Synthetic answer prompt'));
  assert.match(await read('#test-history-list li:first-child'), /3 題中 3 題符合 · Claude Code/);

  // Cancel: the finished question stays, the rest are marked, and a cancelled run is not a score.
  await fake(`fake.jobDelay = 300`);
  await click('#run-test');
  await ready(`${text('#progress-text')}.startsWith('測試第 2／3 題')`, 30_000);
  await click('#run-cancel');
  await ready(`document.querySelector('#tab-test-button').dataset.state === 'failed' && document.querySelector('#progress')?.hidden !== false`, 30_000);
  await fake(`fake.jobDelay = 60`);
  assert.match(await read('#test-summary'), /^已取消/);
  assert.deepEqual(await outcomes(), ['match', 'cancelled', 'cancelled']);
  assert.equal(await frame.dom(`document.querySelectorAll('#test-history-list li').length`), 1, 'a cancelled run is not a score');
});

test('全部自動執行 runs 測試 when there are questions and skips it when there are none; a low score never stops 推送', async () => {
  await open();
  await openKb('Example procedures');
  await click('#run-all');
  await ready(`document.querySelector('#tab-push-button').dataset.state === 'done' && document.querySelector('#progress')?.hidden !== false`, 60_000);
  assert.equal(await stageState('test'), 'skipped');
  assert.ok(!await fake(`fake.calls.some(call => call.method === 'jobs.start' && call.params.input.op === 'ask')`));

  await open();
  await seedQuestions([{ id: 'q-1', query: 'What is the X100 calibration interval?', answer: '12 months', class: 'answerable', evidence: [] }], 'example-procedures');
  await openKb('Example procedures');
  await click('#run-all');
  await ready(`document.querySelector('#tab-push-button').dataset.state === 'done' && document.querySelector('#progress')?.hidden !== false`, 60_000);
  assert.equal(await stageState('test'), 'done');
  assert.match(await read('#tab-test-button'), /0\/1 符合/);
  assert.ok(await fake(`fake.calls.some(call => call.method === 'repo.remote' && call.params.action === 'push')`), 'pushed after a low score');
  assert.equal(await read('#kb-note'), '全部階段都完成了。');
});

test('stage 5 測試 (1.0.4): a large set loads in pages; a set that does not load is never edited, and loads again', async () => {
  const many = Array.from({ length: 120 }, (_, index) => ({ id: `q-${index + 1}`, query: `Synthetic question ${index + 1} about the X100?`,
    answer: null, class: 'answerable', evidence: [] }));
  await open();
  await seedQuestions(many);
  await fake(`fake.questionPage = 50`);
  await openKb('Example instruments');
  await tab('test');
  await ready(`document.querySelectorAll('#question-list li').length === 120`, 30_000);
  assert.deepEqual(await fake<(string | null)[]>(`fake.calls.filter(call => call.method === 'jobs.start' && call.params.input.op === 'questions').map(call => call.params.input.cursor)`),
    [null, '50', '100']);
  assert.equal(await read('#questions-title'), '題庫（120 題）');

  // The second page fails: the page keeps nothing of the set, says why, and every button that changes the set is off.
  await open();
  await seedQuestions(many);
  await fake(`fake.questionPage = 50`);
  await fake(`fake.questionsFail = 'timed-out'`);
  await openKb('Example instruments');
  await tab('test');
  await ready(`Boolean(document.querySelector('#questions-error'))`, 30_000);
  assert.match(await read('#questions-error'), /^處理太久而停止。題庫沒有完整載入/);
  assert.doesNotMatch(await read('#questions-error'), /知識庫沒有改變/);
  for (const button of ['#question-new', '#questions-import']) assert.equal(await frame.dom(`document.querySelector(${q(button)}).disabled`), true, button);
  assert.equal(await frame.dom('document.querySelector("#run-test").disabled'), true);
  assert.equal(await read('#run-test-reason'), '題庫沒有完整載入，請先重新載入題庫。');
  assert.equal(await read('#questions-title'), '題庫', 'no count while the set is not loaded (「0 題」 would read as empty)');
  assert.equal(await frame.dom(`document.querySelectorAll('#question-list li').length`), 0);
  const commits = await fake<number>(`fake.repos.get('example-instruments').commits.length`);
  await screenshot('20-stage-test-load-error');
  // 重新載入題庫 once the set can be read again.
  await fake(`fake.questionsFail = null`);
  await click('#questions-reload');
  await ready(`document.querySelectorAll('#question-list li').length === 120 && !document.querySelector('#questions-error')`, 30_000);
  assert.equal(await fake(`fake.repos.get('example-instruments').questions.length`), 120, 'nothing was saved over the set');
  assert.equal(await fake<number>(`fake.repos.get('example-instruments').commits.length`), commits);

  // Deleting the question open in the editor closes the editor; the other 119 stay as they were.
  await click('#question-list li:nth-child(5) [data-edit]');
  await ready(`document.querySelector('#question-query')?.value === 'Synthetic question 5 about the X100?'`);
  await click('#question-list li:nth-child(5) [data-delete]');
  await ready(`${text('#questions-note')} === '題目已刪除。' && document.querySelectorAll('#question-list li').length === 119`, 30_000);
  assert.equal(await frame.dom(`Boolean(document.querySelector('#question-editor'))`), false, 'the editor of the deleted question closed');
  const saves = await fake<{ changes: unknown[] }[]>(`fake.calls.filter(call => call.method === 'jobs.start' && call.params.input.op === 'questions-save').map(call => call.params.input)`);
  assert.deepEqual(saves.map(input => input.changes), [[{ delete: 'q-5' }]], 'only the change is sent, never the whole set');
  assert.deepEqual((await fake<{ id: string }[]>(`fake.repos.get('example-instruments').questions`)).map(item => item.id),
    many.filter(item => item.id !== 'q-5').map(item => item.id));
  await idle();
});

test('stage 5 測試 (1.0.4): an unreadable verdict is 無法判斷; the run stays busy until its score is kept; test messages say only the reason', async () => {
  await open();
  await seedQuestions([
    { id: 'q-1', query: 'What is the X100 calibration interval?', answer: '18 months', class: 'answerable', evidence: [] },
    { id: 'q-2', query: 'What is the X100 calibration interval, unclear?', answer: '18 months', class: 'answerable', evidence: [] },
    { id: 'q-3', query: 'Please fail this question', answer: null, class: 'answerable', evidence: [] },
  ]);
  await openKb('Example instruments');
  await tab('test');
  await ready(`document.querySelectorAll('#question-list li').length === 3`);
  await fake(`fake.viewerDelay = 1500`);
  await click('#run-test');
  // Every question has finished, but the score is still being kept: the stage is still busy, so no second run starts.
  await browser.ready(`(window.fake.viewerPending ?? 0) === 1`, 30_000);
  assert.equal(await frame.dom(`document.querySelectorAll('#test-result-list > li[data-outcome="queued"], #test-result-list > li[data-outcome="running"]').length`), 0);
  assert.equal(await frame.dom('document.querySelector("#run-test").disabled'), true, 'busy until the score is kept');
  await ready(`document.querySelector('#tab-test-button').dataset.state === 'done' && document.querySelector('#progress')?.hidden !== false`, 30_000);
  assert.equal(await fake<number>(`fake.viewerPending ?? 0`), 0);
  await fake(`fake.viewerDelay = 0`);
  assert.deepEqual(await outcomes(), ['match', 'unknown', 'failed']);
  assert.equal(await read('#test-summary'), '3 題中 1 題符合 · 1 題無法判斷 · 1 題無法完成');
  assert.match(await read('#test-result-list > li[data-outcome="unknown"]'), /^\? 無法判斷/);
  assert.match(await read('#test-result-list > li[data-outcome="unknown"]'), /答案判斷：無法判斷是否一致/);
  assert.equal(await read('#test-result-list > li[data-outcome="failed"] .error-text'), 'Gateway 模型沒有回應。');
  assert.match(await read('#test-history-list li'), /3 題中 1 題符合/);
  assert.equal(await frame.dom(`document.querySelectorAll('#test-history-list li').length`), 1);
  await frame.dom(`document.querySelectorAll('#test-result-list details').forEach(item => { item.open = true; })`);
  await screenshot('21-stage-test-unknown');
});

test('全部自動執行 (1.0.4): a question set that cannot be read is reported, not skipped; deleting a KB forgets its last test run', async () => {
  await open();
  await seedQuestions([{ id: 'q-1', query: 'What is the X100 calibration interval?', answer: '18 months', class: 'answerable', evidence: [] }], 'example-procedures');
  await fake(`fake.questionsFail = 'timed-out'`);
  await openKb('Example procedures');
  await click('#run-all');
  await ready(`document.querySelector('#tab-push-button').dataset.state === 'done' && document.querySelector('#progress')?.hidden !== false`, 60_000);
  assert.equal(await stageState('test'), 'failed', 'not 略過');
  assert.equal(await read('#kb-error'), '處理太久而停止。');
  assert.notEqual(await read('#kb-note'), '全部階段都完成了。');
  assert.ok(!await fake(`fake.calls.some(call => call.method === 'jobs.start' && call.params.input.op === 'ask')`));
  await fake(`fake.questionsFail = null`);

  // A test run of this session, then 刪除: a new knowledge base with the same id starts without it.
  await tab('test');
  await click('#questions-reload');
  await ready(`document.querySelectorAll('#question-list li').length === 1`, 30_000);
  await click('#run-test');
  await ready(`document.querySelector('#tab-test-button').dataset.state === 'done' && document.querySelector('#progress')?.hidden !== false`, 60_000);
  assert.equal(await frame.dom(`document.querySelector('#test-results').hidden`), false);
  await tab('settings');
  await click('#settings-delete');
  await click('#delete-confirm-yes');
  await ready(`Boolean(document.querySelector('#new-kb'))`, 30_000);
  await click('#new-kb');
  await type('#create-name', 'Example procedures');
  await click('#create-submit');
  await ready(`${text('#kb-title')} === 'Example procedures'`, 30_000);
  assert.equal(await fake(`fake.repos.has('example-procedures')`), true, 'the same id again');
  await tab('test');
  await ready(`Boolean(document.querySelector('#questions-empty'))`, 30_000);
  assert.equal(await frame.dom(`document.querySelector('#test-results').hidden`), true, 'no test run of the deleted knowledge base');
  // 1.0.5: nor its remembered scores, also after the page loads again from the viewer store.
  assert.ok(await frame.dom(`Boolean(document.querySelector('#test-history-none'))`), 'no score history of the deleted knowledge base');
  await browser.evaluate(`window.reopen()`);
  await browser.ready(`document.body.hasAttribute('data-ready')`, 30_000);
  frame = await frameAt(browser, '/ui/index.html');
  await browser.evaluate(`document.querySelector('iframe').focus()`);
  await openKb('Example procedures');
  await tab('test');
  await ready(`Boolean(document.querySelector('#test-history-none'))`, 30_000);
});

test('a new visit of the same knowledge base is not drawn over by a run of the earlier visit (1.0.3 item C)', async () => {
  await open();
  await seedQuestions(questionSet.slice(0, 3));
  await openKb('Example instruments');
  await tab('test');
  await ready(`document.querySelectorAll('#question-list li').length === 3`);
  await fake(`fake.jobDelay = 400`);
  await click('#run-test');
  await ready(`${text('#progress-text')}.startsWith('測試第 1／3 題')`, 30_000);
  // ← and straight back: the run is cancelled; the new visit shows the stage as not done, without progress.
  await click('#back');
  await openKb('Example instruments');
  await fake(`fake.jobDelay = 60`);
  await ready(`document.querySelector('#tab-test-button').dataset.state === 'failed'`, 30_000);
  await delay(1500);
  assert.equal(await fake<number>(`fake.calls.filter(call => call.method === 'jobs.start' && call.params.input.op === 'ask').length`), 1,
    'no question started after the run was cancelled');
  assert.ok(await frame.dom(`document.querySelector('#progress')?.hidden !== false`), 'no stale progress on the new visit');
  assert.equal(await frame.dom(`document.querySelector('#tab-test-button').getAttribute('aria-selected')`), 'true', 'the tab is kept');
  assert.match(await read('#test-summary'), /^已取消/);
});

test('a raw-file preview starts one raw-text job while it loads; the card panel names raw files without the hash prefix (1.0.3 item C)', async () => {
  await open();
  await openKb('Example instruments');
  await ready(`Boolean(document.querySelector('#raw-list [data-preview]'))`);
  // 原始碼 is chosen before the file (1.0.5: the view is kept when another file is chosen).
  await frame.dom(`document.querySelector('#raw-list [data-preview]').click()`);
  await click('#preview-mode-source');
  await frame.dom(`document.querySelector('#raw-preview-close').click()`);
  await ready(`Boolean(document.querySelector('#preview-empty'))`);
  await fake(`fake.jobDelay = 300`);
  await frame.dom(`document.querySelector('#raw-list [data-preview]').click()`);
  for (const locale of ['en', 'zh-TW']) {
    await browser.evaluate(`(() => { const select = document.querySelector('#locale'); select.value = ${q(locale)}; select.dispatchEvent(new Event('change')); })()`);
  }
  await ready(`${text('#raw-preview pre')}.startsWith('Synthetic text rendition of')`, 30_000);
  await fake(`fake.jobDelay = 60`);
  assert.equal(await fake<number>(`fake.calls.filter(call => call.method === 'jobs.start' && call.params.input.op === 'raw-text').length`), 1);
  await tab('ingest');
  await ready(`Boolean(document.querySelector('#cards-list [data-card="x100-calibration-interval"]'))`);
  await click('#cards-list [data-card="x100-calibration-interval"]');
  await ready(`Boolean(document.querySelector('#card-raw'))`);
  assert.match(await read('#card-raw li'), /x100-user-manual\.pdf/);
  assert.doesNotMatch(await read('#card-raw li'), /raw\/[0-9a-f]{12}-/);
});

// ---- 1.0.5 ----

const byteReads = (path?: string) => fake<number>(`fake.byteReads.filter(read => ${path ? `read.path === ${JSON.stringify(path)}` : 'true'}).length`);

/** Chooses a raw file in the list of 1 原始資料 by its name and waits for the right pane to show it. */
async function showFile(name: string) {
  await ready(`[...document.querySelectorAll('#raw-list [data-preview]')].some(button => button.textContent === ${q(name)})`);
  await frame.dom(`[...document.querySelectorAll('#raw-list [data-preview]')].find(button => button.textContent === ${q(name)}).click()`);
  await ready(`${text('#raw-preview-title')} === ${q(name)}`);
}

test('1.0.5 stage 1 previews in two panes: HTML without scripts, PDF, PNG, Office text with 用系統開啟, 原始碼, and one load per file', async () => {
  await open();
  const files = await fake<{ sha256: string; path: string; name: string }[]>(`fake.addPreviewFiles()`);
  const path = (name: string) => files.find(file => file.name === name)!.path;
  await openKb('Example instruments');
  await ready(`${text('#raw-list-title')} === '知識庫裡的原始資料（7）'`);
  // Two panes: the list (with 選用) on the left, the preview on the right.
  assert.ok(await frame.dom(`Boolean(document.querySelector('#raw-panes > #raw-files-block #raw-list input[type=checkbox]') && document.querySelector('#raw-panes > #raw-preview'))`));
  assert.equal(await read('#preview-empty'), '在左邊選一個檔案，這裡會顯示它的內容。');
  const [left, right] = await frame.dom<number[]>(`[document.querySelector('#raw-files-block').getBoundingClientRect().left, document.querySelector('#raw-preview').getBoundingClientRect().left]`);
  assert.ok(right > left + 200, 'side by side');

  // HTML: a sandboxed frame without scripts; the sanitised document has no script, event attribute, remote image or form.
  await frame.evaluate(`window.__messages = []; addEventListener('message', event => { if (typeof event.data === 'string') window.__messages.push(event.data); })`);
  await showFile('x100-overview.html');
  await ready(`Boolean(document.querySelector('#preview-html'))`);
  assert.equal(await frame.dom(`document.querySelector('#preview-html').getAttribute('sandbox')`), '');
  const srcdoc = await frame.dom<string>(`document.querySelector('#preview-html').srcdoc`);
  assert.match(srcdoc, /<h1>X100 overview<\/h1>/);
  assert.match(srcdoc, /<td>18 months<\/td>/);
  assert.doesNotMatch(srcdoc, /<script|onclick|example\.com|<form|<iframe|<style|postMessage/i);
  await delay(800);
  assert.deepEqual(await frame.evaluate<string[]>(`window.__messages.filter(message => message.startsWith('kb-html'))`), [], 'no script of the file ran');
  assert.equal(await frame.dom(`document.querySelector('#preview-mode-preview').getAttribute('aria-pressed')`), 'true');
  await screenshot('A1-stage-raw-html-preview');
  // 原始碼 of a text type is the file's own text (the HTML source, shown as text).
  await click('#preview-mode-source');
  await ready(`${text('#preview-source')}.includes('<script>parent.postMessage')`);
  assert.equal(await frame.dom(`document.querySelectorAll('#preview-source script').length`), 0);
  assert.equal(await byteReads(path('x100-overview.html')), 1, 'the bytes were read once for both views');
  await click('#preview-mode-preview');
  await ready(`Boolean(document.querySelector('#preview-html'))`);

  // PDF: drawn with pdf.js inside the page, page by page.
  await showFile('x100-datasheet.pdf');
  await ready(`document.querySelector('#pdf-paper')?.dataset.rendered === '1'`, 30_000);
  assert.equal(await read('#pdf-count'), '/ 2');
  assert.ok(await frame.dom(`document.querySelector('#pdf-paper canvas').width > 100`));
  await screenshot('A2-stage-raw-pdf-preview');
  await click('#pdf-next');
  await ready(`document.querySelector('#pdf-paper')?.dataset.rendered === '2'`, 30_000);
  // 原始碼 of a PDF is its stored text rendition.
  await click('#preview-mode-source');
  await ready(`${text('#raw-preview pre')}.startsWith('Synthetic text rendition of x100-datasheet.pdf')`);
  await click('#preview-mode-preview');

  // PNG: shown as an image.
  await showFile('x100-response-chart.png');
  await ready(`document.querySelector('#preview-image')?.complete && document.querySelector('#preview-image').naturalWidth === 480`, 30_000);
  assert.match(await frame.dom<string>(`document.querySelector('#preview-image').src`), /^blob:/);
  await screenshot('A3-stage-raw-image-preview');

  // Word: the converted text and 用系統開啟 (OEP's Office preview is not reachable from an Application page).
  await showFile('x100-service-notes.docx');
  await ready(`${text('#preview-fallback')}.startsWith('Office 檔案在這裡顯示轉檔後的文字') && ${text('#raw-preview pre')}.startsWith('Synthetic text rendition')`);
  assert.equal(await byteReads(path('x100-service-notes.docx')), 0, 'an Office file needs no bytes');
  await click('#preview-open');
  await browser.ready(`window.fake.opened.some(item => item.target === 'repo-file' && item.path === ${q(path('x100-service-notes.docx'))})`);
  await screenshot('A4-stage-raw-office-fallback');

  // A large file waits for 載入預覽: nothing is read before.
  await showFile('x900-large-scan.pdf');
  await ready(`${text('#preview-large')}.startsWith('這個檔案有 3.0 MB，預覽要分 25 次讀取')`);
  assert.equal(await byteReads(path('x900-large-scan.pdf')), 0);
  await screenshot('A5-stage-raw-large-file');

  // Back to earlier files and a language switch: drawn from the kept bytes, no new job.
  const before = await byteReads();
  await showFile('x100-overview.html');
  await ready(`Boolean(document.querySelector('#preview-html'))`);
  await showFile('x100-datasheet.pdf');
  await ready(`document.querySelector('#pdf-paper')?.dataset.rendered === '1'`, 30_000);
  for (const locale of ['en', 'zh-TW']) {
    await browser.evaluate(`(() => { const select = document.querySelector('#locale'); select.value = ${q(locale)}; select.dispatchEvent(new Event('change')); })()`);
  }
  await ready(`document.querySelector('#pdf-paper')?.dataset.rendered === '1'`, 30_000);
  assert.equal(await byteReads(), before, 'no new raw-bytes job');
  assert.deepEqual(await unlabelled(), []);

  // A card's raw file opens here too (在原始資料中查看).
  await tab('ingest');
  await ready(`Boolean(document.querySelector('#cards-list [data-card="x100-calibration-interval"]'))`);
  await click('#cards-list [data-card="x100-calibration-interval"]');
  await ready(`Boolean(document.querySelector('#card-raw [data-show]'))`);
  await click('#card-raw [data-show]');
  await ready(`document.querySelector('#tab-raw-button').getAttribute('aria-selected') === 'true' && ${text('#raw-preview-title')} === 'x100-user-manual.pdf'`);
  assert.ok(await frame.dom(`!document.querySelector('#card-panel')`), 'the card panel closed');
  await ready(`document.querySelector('.select-row[aria-current=true] [data-preview]')?.textContent === 'x100-user-manual.pdf'`);
});

test('1.0.5 stage 1 preview: a large file loads in ranges after 載入預覽 and an unreadable PDF says so in plain words', async () => {
  await open();
  const files = await fake<{ sha256: string; path: string; name: string }[]>(`fake.addPreviewFiles()`);
  await openKb('Example instruments');
  await showFile('x900-large-scan.pdf');
  await ready(`${text('#preview-large')}.startsWith('這個檔案有 3.0 MB，預覽要分 25 次讀取')`);
  // The fake answers 1 MiB ranges (core: 128 KiB), so the 3 MB file takes 4 jobs here and stays inside OEP's 20 a minute.
  await fake(`fake.rangeBytes = 1048576`);
  await click('#preview-load');
  // ← and back during the load: it stops, keeps its ranges and goes on from there (each range is read once).
  await fake(`fake.jobDelay = 250`);
  await ready(`${text('#preview-loading')}.startsWith('正在讀取檔案… 33%')`, 30_000);
  await tab('ingest');
  await tab('raw');
  await showFile('x900-large-scan.pdf');
  await fake(`fake.jobDelay = 60`);
  await ready(`Boolean(document.querySelector('#preview-pdf-error'))`, 60_000);
  assert.equal(await read('#preview-pdf-error'), '這個 PDF 無法在這裡顯示，請按「用系統開啟」，或切換到「原始碼」看轉檔文字。');
  const reads = await fake<{ path: string; offset: number }[]>(`fake.byteReads`);
  assert.ok(reads.every(item => item.path === files.find(file => file.name === 'x900-large-scan.pdf')!.path));
  // Every range was asked for once, in order (a range cancelled in flight is asked for again).
  assert.deepEqual([...new Set(reads.map(item => item.offset))], [0, 1048576, 2097152, 3145728]);
  assert.ok(reads.length <= 5, JSON.stringify(reads));
});


// ---- Knowledge 1.0.6 ④ 資料庫內容, in the style of sqlite-web (owner request) and the 1.0.5 review fixes ----

/** Opens ④ → 資料庫內容 of Example instruments and waits for the table list. */
async function openDatabase(setup = '') {
  await open();
  if (setup) await fake(setup);
  await openKb('Example instruments');
  await tab('edition');
  await click('#edition-view-db');
  await ready(`document.querySelectorAll('#db-tables [data-table]').length > 0`, 30_000);
}
const tableNames = () => frame.dom<string[]>(`[...document.querySelectorAll('#db-tables [data-table]')].map(item => item.textContent)`);
const jobCount = (op: string) => fake<number>(`fake.calls.filter(call => call.method === 'jobs.start' && call.params.input.op === ${q(op)}).length`);
const gridColumn = (id: string, column: string) => frame.dom<string[]>(`(() => {
  const heads = [...document.querySelectorAll('#${id} thead th')].map(item => item.querySelector('button')?.dataset.sort ?? item.textContent);
  return [...document.querySelectorAll('#${id} tbody tr')].map(row => row.children[heads.indexOf(${q(column)})]?.textContent);
})()`);

test('1.0.6 ④ 資料庫內容: the table list filters, hides helper tables, and the tabs 結構 | 內容 show structure and a striped grid', async () => {
  await openDatabase(`fake.dbPage = 2`);
  // Helper tables (sqlite_schema) are hidden until 顯示輔助表格.
  assert.deepEqual(await tableNames(), ['card_tags', 'cards', 'meta', 'raw', 'relations', 'tags']);
  assert.equal(await frame.dom(`document.querySelector('#db-filter').placeholder`), '表格名稱…');
  await click('#db-helpers');
  await ready(`document.querySelectorAll('#db-tables [data-table]').length === 7`);
  assert.equal((await tableNames())[0], 'sqlite_schema');
  await click('#db-helpers');
  await ready(`document.querySelectorAll('#db-tables [data-table]').length === 6`);
  // The filter narrows the list in the page (no job per keystroke).
  const tablesJobs = await jobCount('db-tables');
  await type('#db-filter', 'TAG');
  await ready(`document.querySelectorAll('#db-tables [data-table]').length === 2`);
  assert.deepEqual(await tableNames(), ['card_tags', 'tags']);
  await type('#db-filter', 'nothing-like-this');
  await ready(`${text('#db-tables')} === '沒有符合的資料表。'`);
  await type('#db-filter', '');
  assert.equal(await jobCount('db-tables'), tablesJobs);

  // 內容 is the first tab; the first table is chosen at once.
  await ready(`document.querySelector('#db-tab-content').getAttribute('aria-selected') === 'true' && Boolean(document.querySelector('#db-rows table'))`, 30_000);
  assert.equal(await read('#db-table-title'), 'card_tags · 6 列');
  await click('#db-tables [data-table="raw"]');
  await ready(`document.querySelector('#db-tables [aria-current="true"]')?.dataset.table === 'raw' && Boolean(document.querySelector('#db-rows table'))`, 30_000);
  // NULL is a small label, numbers are right-aligned.
  await click('#db-rows [data-sort="path"]');
  await ready(`document.querySelector('#db-rows th[aria-sort]')?.getAttribute('aria-sort') === 'ascending'`, 30_000);
  assert.equal(await frame.dom(`document.querySelectorAll('#db-rows td.null .db-null').length`), 1);
  assert.equal(await frame.dom(`document.querySelector('#db-rows td.null').textContent`), 'NULL');
  assert.ok(await frame.dom(`[...document.querySelectorAll('#db-rows td.num')].every(cell => getComputedStyle(cell).textAlign === 'end' || getComputedStyle(cell).textAlign === 'right')`));
  assert.notEqual(await frame.dom(`getComputedStyle(document.querySelector('#db-rows tbody tr:nth-child(2)')).backgroundColor`),
    await frame.dom(`getComputedStyle(document.querySelector('#db-rows tbody tr:nth-child(1)')).backgroundColor`), 'striped rows');

  // Sorting and the pager « ‹ 第 x / y 頁 › ».
  await click('#db-tables [data-table="cards"]');
  await ready(`document.querySelector('#db-tables [aria-current="true"]')?.dataset.table === 'cards' && Boolean(document.querySelector('#db-rows table'))`, 30_000);
  await click('#db-rows [data-sort="title"]');
  await ready(`document.querySelector('#db-rows th[aria-sort]')?.getAttribute('aria-sort') === 'ascending'`, 30_000);
  assert.deepEqual(await gridColumn('db-rows', 'title'), ['X100 calibration interval', 'X100 front panel overview']);
  assert.equal(await read('#db-rows-pager-page'), '第 1 / 2 頁');
  assert.equal(await frame.dom(`document.querySelector('#db-rows-pager-first').disabled && document.querySelector('#db-rows-pager-previous').disabled`), true);
  await click('#db-rows-pager-next');
  await ready(`${text('#db-rows-pager-page')} === '第 2 / 2 頁'`, 30_000);
  assert.deepEqual(await gridColumn('db-rows', 'title'), ['X200 safety notes']);
  assert.equal(await frame.dom(`document.querySelector('#db-rows-pager-last').disabled`), true);
  await click('#db-rows-pager-first');
  await ready(`${text('#db-rows-pager-page')} === '第 1 / 2 頁' && Boolean(document.querySelector('#db-rows table'))`, 30_000);
  // A page seen before is drawn from the cache: no job.
  const rowJobs = await jobCount('db-rows');
  await click('#db-rows-pager-next');
  await ready(`${text('#db-rows-pager-page')} === '第 2 / 2 頁' && Boolean(document.querySelector('#db-rows table'))`, 30_000);
  assert.equal(await jobCount('db-rows'), rowJobs);
  await click('#db-rows [data-sort="title"]');
  await ready(`document.querySelector('#db-rows th[aria-sort]')?.getAttribute('aria-sort') === 'descending'`, 30_000);
  assert.deepEqual(await gridColumn('db-rows', 'title'), ['X200 safety notes', 'X100 front panel overview'], 'descending, back on the first page');
  // Long text is one line with the value in a tooltip; a click shows all of it.
  const body = `document.querySelector('#db-rows tbody tr td:nth-child(7)')`;
  assert.ok((await frame.dom<string>(`${body}.title`)).length > 20);
  assert.equal(await frame.dom(`getComputedStyle(${body}).whiteSpace`), 'nowrap');
  await frame.dom(`document.querySelector('#db-view').scrollIntoView({ block: 'start' })`);
  await screenshot('D2-database-content');
  await frame.dom(`${body}.click()`);
  assert.equal(await frame.dom(`getComputedStyle(${body}).whiteSpace`), 'pre-wrap');

  // 結構: the columns (name, type, not null, default, pk), the CREATE statement and the indexes.
  await click('#db-tables [data-table="card_tags"]');
  await click('#db-tab-structure');
  await ready(`Boolean(document.querySelector('#db-structure table'))`, 30_000);
  assert.deepEqual(await frame.dom(`[...document.querySelectorAll('#db-structure thead th')].map(item => item.textContent)`), ['name', 'type', 'not null', 'default', 'pk']);
  assert.deepEqual(await frame.dom(`[...document.querySelectorAll('#db-structure tbody tr')].map(row => row.children[0].textContent + ' ' + row.children[1].textContent)`),
    ['card_id TEXT', 'tag_id INTEGER']);
  assert.equal(await read('#db-create'), 'CREATE TABLE card_tags (card_id, tag_id) STRICT');
  assert.match(await read('#db-indexes'), /card_tags_tag \(tag_id\)/);
  const schemaJobs = await jobCount('db-schema');
  await click('#db-tab-content');
  await click('#db-tab-structure');
  await ready(`Boolean(document.querySelector('#db-structure table'))`);
  assert.equal(await jobCount('db-schema'), schemaJobs, 'a structure seen before starts no job');
  await frame.dom(`document.querySelector('#db-view').scrollIntoView({ block: 'start' })`);
  await screenshot('D1-database-structure');
  // The tabs work with the arrow keys.
  await frame.dom(`document.querySelector('#db-tab-structure').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))`);
  await ready(`document.querySelector('#db-tab-content').getAttribute('aria-selected') === 'true' && document.activeElement.id === 'db-tab-content'`);
  assert.deepEqual(await unlabelled(), []);
  await fake(`fake.dbPage = null`);
});

test('1.0.6 ④ 資料庫內容 查詢: history with Shift+↑/↓, examples, 表格定義, export JSON and CSV, 說明, copy a row, refused writes', async () => {
  await openDatabase();
  await click('#db-tab-query');
  await ready(`Boolean(document.querySelector('#db-sql'))`);
  assert.equal(await read('#db-query-title'), '查詢');
  assert.equal(await read('#db-sql-hint'), 'Shift + ↑/↓ 切換最近執行過的查詢');
  assert.equal(await frame.dom(`document.querySelector('#db-export-csv').disabled`), true);
  const runQuery = async (sql: string) => {
    await type('#db-sql', sql);
    await click('#db-run');
    await ready(`!document.querySelector('#db-query-running') && Boolean(document.querySelector('#db-query-note, #db-query-error'))`, 30_000);
  };
  await runQuery('SELECT id, title FROM cards');
  assert.equal(await read('#db-query-note'), '結果（1–3）');
  assert.deepEqual(await gridColumn('db-query-rows', 'id'), ['x100-calibration-interval', 'x100-front-panel', 'x200-safety-notes']);
  // Sorting a result is done in the page.
  const queryJobs = await jobCount('db-query');
  await click('#db-query-rows [data-sort="id"]');
  await click('#db-query-rows [data-sort="id"]');
  await ready(`document.querySelector('#db-query-rows th[aria-sort]')?.getAttribute('aria-sort') === 'descending'`);
  assert.equal(await jobCount('db-query'), queryJobs);
  await runQuery('SELECT * FROM meta');
  assert.equal(await read('#db-query-note'), '結果（1–3）');

  // Shift + ↑ / ↓ walks the queries run before.
  const key = (name: string) => frame.dom(`document.querySelector('#db-sql').dispatchEvent(new KeyboardEvent('keydown', { key: ${q(name)}, shiftKey: true, bubbles: true, cancelable: true }))`);
  await type('#db-sql', '');
  await key('ArrowUp');
  assert.equal(await frame.dom(`document.querySelector('#db-sql').value`), 'SELECT * FROM meta');
  await key('ArrowUp');
  assert.equal(await frame.dom(`document.querySelector('#db-sql').value`), 'SELECT id, title FROM cards');
  await key('ArrowUp');
  assert.equal(await frame.dom(`document.querySelector('#db-sql').value`), 'SELECT id, title FROM cards', 'stays at the oldest');
  await key('ArrowDown');
  assert.equal(await frame.dom(`document.querySelector('#db-sql').value`), 'SELECT * FROM meta');
  await key('ArrowDown');
  assert.equal(await frame.dom(`document.querySelector('#db-sql').value`), '');

  // 「SQL 說明」 puts an example in the box (it does not run it).
  await choose('#db-examples', '2');
  await ready(`document.querySelector('#db-sql').value.startsWith('SELECT g.name, g.value, COUNT(*) AS cards')`);
  // ± 表格定義 shows the chosen table's columns next to the box.
  await click('#db-definition-toggle');
  await ready(`Boolean(document.querySelector('#db-definition li'))`, 30_000);
  assert.equal(await frame.dom(`document.querySelector('#db-definition h4').textContent`), 'card_tags');
  assert.equal(await frame.dom(`document.querySelector('#db-definition-toggle').getAttribute('aria-pressed')`), 'true');

  // 匯出 JSON / CSV: the current result; the CSV starts with a BOM.
  await runQuery('SELECT id, title FROM cards');
  await click('#db-export-json');
  await ready(`${text('#db-export-note')} === '已匯出。'`);
  const json = await fake<{ name: string; type: string; text: string }>(`fake.downloads.at(-1)`);
  assert.equal(json.name, 'example-instruments-query.json');
  assert.deepEqual(JSON.parse(json.text)[0], { id: 'x100-calibration-interval', title: 'X100 calibration interval' });
  const downloads = await fake<number>(`fake.downloads.length`);
  await click('#db-export-csv');
  for (let tries = 0; tries < 100 && await fake<number>(`fake.downloads.length`) === downloads; tries++) await delay(50);
  const csv = await fake<{ name: string; type: string; text: string; head: number[] }>(`fake.downloads.at(-1)`);
  assert.equal(csv.name, 'example-instruments-query.csv');
  assert.deepEqual(csv.head, [0xef, 0xbb, 0xbf]);
  assert.equal(csv.text.replace(/^﻿/, '').split('\r\n')[0], 'id,title');

  // Copy a row: tab-separated.
  // The clipboard is stubbed in the page's own world (frame.dom runs in an isolated one).
  await frame.evaluate(`Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async value => { window.copiedRow = value; } } })`);
  await click('#db-query-rows tbody tr .db-copy');
  await ready(`document.querySelector('#db-query-rows tbody tr .db-copy').title === '已複製'`);
  assert.equal(await frame.evaluate(`window.copiedRow`), 'x100-calibration-interval\tX100 calibration interval');
  await frame.dom(`document.querySelector('#db-query-title').scrollIntoView({ block: 'start' })`);
  await screenshot('D3-database-query');

  // 說明: EXPLAIN QUERY PLAN of the statement.
  await click('#db-explain');
  await ready(`${text('#db-query-note')} === '查詢計畫（1–1）'`, 30_000);
  assert.equal(await fake(`fake.calls.filter(call => call.method === 'jobs.start' && call.params.input.op === 'db-query').at(-1).params.input.explain`), true);
  assert.deepEqual(await gridColumn('db-query-rows', 'detail'), ['SCAN cards']);

  // Writes, ATTACH, several statements and a runaway query are refused in plain words.
  const refused = async (sql: string, message: string) => {
    await runQuery(sql);
    assert.equal(await read('#db-query-error'), message);
  };
  await refused('DELETE FROM cards', '資料庫只能讀取：這個查詢（DELETE）會改動資料或使用不允許的指令，所以沒有執行。');
  await refused("ATTACH DATABASE 'other.db' AS other", '資料庫只能讀取：這個查詢（ATTACH）會改動資料或使用不允許的指令，所以沒有執行。');
  await refused('SELECT id FROM cards; DELETE FROM cards', '一次只能執行一個查詢，請把多個查詢分開執行。');
  await refused('SELEC title FROM cards', '查詢沒有成功：near "SELEC": syntax error');
  await refused('WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n) SELECT x FROM n', '查詢太久，已停止。請縮小查詢範圍後再試。');
  assert.equal(await fake(`fake.head('example-instruments').kind`), 'import', 'nothing changed');
  // At most N rows come back; the page says it shows the first N.
  await fake(`fake.queryCap = 2`);
  await runQuery('SELECT id FROM cards');
  assert.equal(await read('#db-query-more'), '只顯示前 2 列（最多顯示 2 列）。');
  await fake(`fake.queryCap = null`);
  // The query and its history stay for this knowledge base when the cards view is opened and closed.
  await click('#edition-view-cards');
  await ready(`Boolean(document.querySelector('#card-list'))`, 30_000);
  await click('#edition-view-db');
  await ready(`Boolean(document.querySelector('#db-sql'))`, 30_000);
  assert.equal(await frame.dom(`document.querySelector('#db-sql').value`), 'SELECT id FROM cards');
  assert.deepEqual(await unlabelled(), []);
});

test('1.0.6 review B1/B2: a failed or oversized database load waits for 重試 and never loads again by itself', async () => {
  await open();
  await fake(`fake.dbFailures = { 'db-tables': 1 }`);
  await openKb('Example instruments');
  await tab('edition');
  await click('#edition-view-db');
  await ready(`Boolean(document.querySelector('#db-tables-retry'))`, 30_000);
  const tablesJobs = await jobCount('db-tables');
  // Drawing again (another view and back) does not start the load again.
  await click('#edition-view-cards');
  await click('#edition-view-db');
  await ready(`Boolean(document.querySelector('#db-tables-retry'))`);
  await delay(300);
  assert.equal(await jobCount('db-tables'), tablesJobs);
  await click('#db-tables-retry');
  await ready(`document.querySelectorAll('#db-tables [data-table]').length === 6 && Boolean(document.querySelector('#db-rows table'))`, 30_000);
  // A page of rows that failed: 重試 only.
  await fake(`fake.dbFailures = { 'db-rows': 1 }`);
  await click('#db-tables [data-table="meta"]');
  await ready(`Boolean(document.querySelector('#db-retry'))`, 30_000);
  const rowJobs = await jobCount('db-rows');
  await click('#db-tab-structure');
  await ready(`Boolean(document.querySelector('#db-structure table'))`, 30_000);
  await click('#db-tab-content');
  await ready(`Boolean(document.querySelector('#db-retry'))`);
  await delay(300);
  assert.equal(await jobCount('db-rows'), rowJobs);
  // An answer that came back without its rows (too large for the worker frame) is said in plain words.
  await fake(`fake.dbStripped = true`);
  await click('#db-retry');
  await ready(`${text('#db-rows-error p')} === '這次的結果太大，沒辦法一次顯示。請縮小查詢範圍，或選比較少的欄位。'`, 30_000);
  await click('#db-retry');
  await ready(`Boolean(document.querySelector('#db-rows table'))`, 30_000);
  assert.deepEqual(await gridColumn('db-rows', 'key'), ['format', 'built_from', 'skill_name']);
});

// ---- Knowledge 1.0.6 (field test) ----

test('1.0.6 stage 2 says what the extraction did: counts, one line per file, a link to the reasons; ④ says what changed', async () => {
  await open();
  await openKb('Example instruments');
  await fake(`fake.picks.push({ names: ['good-notes.pdf', 'bad-notes.pdf', 'empty-notes.pdf'] })`);
  await click('#raw-files');
  await click('#run-raw');
  await ready(`${text('#kb-note')}.startsWith('已存入 3 個檔案')`, 30_000);
  await tab('ingest');
  await click('#run-ingest');
  await ready(`Boolean(document.querySelector('#ingest-counts')) && document.querySelector('#progress')?.hidden !== false`, 30_000);
  assert.match(await read('#ingest-counts'), /^1 張卡片接受 · 1 張退回 · 1 個檔案沒有內容/);
  assert.deepEqual(await frame.dom<string[]>(`[...document.querySelectorAll('#ingest-files li')].map(item => item.textContent)`), [
    'good-notes.pdf · 1 張卡片',
    'bad-notes.pdf · 1 張卡片都被退回：缺少必填標籤 topic',
    'empty-notes.pdf · 沒有 Skill 要的內容',
  ]);
  assert.equal(await stageState('ingest'), 'done');
  await screenshot('E2-stage2-summary');
  // The result stays when the person comes back to stage 2.
  await tab('raw');
  await tab('ingest');
  assert.match(await read('#ingest-counts'), /^1 張卡片接受/);
  await click('#ingest-reasons');
  await ready(`document.querySelector('#tab-merge-button').getAttribute('aria-selected') === 'true' && Boolean(document.querySelector('#rejected li'))`);
  // ④: 和前一版相比 once, without a second label.
  await tab('edition');
  await ready(`Boolean(document.querySelector('#edition-changed'))`, 30_000);
  const changed = await read('#edition-changed');
  assert.equal(changed, '和前一版相比：1 張卡片加入或更新，1 張退回。');
  assert.doesNotMatch(changed, /上一次/);
});

test('1.0.6 stage 6 is always there: a local knowledge base offers 放到知識服務, an old server says so plainly', async () => {
  await open();
  await openKb('Example instruments');
  assert.equal(await frame.dom(`Boolean(document.querySelector('#tab-push-button'))`), true);
  // 全部自動執行 marks 推送 as only on this computer, and no stage is left showing as running.
  await click('#run-all');
  await ready(`document.querySelector('#progress')?.hidden !== false && ${text('#tab-push-button')}.includes('只在這台電腦')`, 60_000);
  assert.deepEqual(await frame.dom<string[]>(`[...document.querySelectorAll('#stages [role=tab]')].filter(item => item.dataset.state === 'current').map(item => item.id)`), []);
  await tab('push');
  assert.equal(await read('#push-local'), '這個知識庫目前只存在這台電腦。放到知識服務後，同事也能複製使用，之後的變更都可以推送上去。');
  await screenshot('E3-stage6-local');
  // A server from before repositories: the plain outdated message.
  await fake(`fake.remoteRefusal = { code: 'service-unavailable', params: { issue: 'service-protocol' } }`);
  await click('#push-publish');
  await ready(`${text('#kb-error')}.startsWith('公司知識服務的版本較舊')`, 30_000);
  assert.equal(await fake(`fake.kb('example-instruments').remote`), null);
  await click('#push-publish');
  await ready(`${text('#kb-note')} === '已放到知識服務。之後可以在「推送」分頁推送或取得更新。'`, 30_000);
  assert.equal(await fake(`fake.kb('example-instruments').remote.repositoryId`), 'svc-example-instruments');
  assert.equal(await stageState('push'), 'done');
  assert.ok(!await frame.dom(`Boolean(document.querySelector('#push-local'))`), 'linked now: the push panel');
});

test('1.0.6 a new knowledge base is in the list at once as 建立中…', async () => {
  await open();
  await fake(`fake.jobDelay = 600`);
  await click('#new-kb');
  await ready(`document.querySelector('#create-dialog')?.open`);
  await type('#create-name', 'Example sensors');
  await click('#create-submit');
  await ready(`[...document.querySelectorAll('#kb-rows tr')].some(row => row.textContent.includes('Example sensors') && row.textContent.includes('建立中…'))`, 10_000);
  assert.equal(await frame.dom(`[...document.querySelectorAll('#kb-rows button')].find(button => button.textContent === 'Example sensors').disabled`), true);
  await ready(`${text('#kb-title')} === 'Example sensors'`, 30_000);
  await fake(`fake.jobDelay = 60`);
});

test('1.0.6 stage 5: the question set comes with the knowledge base (no separate load) and saving says so', async () => {
  await open();
  await seedQuestions(questionSet);
  await openKb('Example instruments');
  await tab('test');
  await ready(`document.querySelectorAll('#question-list li').length === 4`, 30_000);
  assert.equal(await fake(`fake.calls.filter(call => call.method === 'jobs.start' && call.params.input.op === 'questions').length`), 0);
  const browse = await fake<{ questions?: boolean }>(`fake.calls.filter(call => call.method === 'jobs.start' && call.params.input.op === 'browse').at(-1).params.input`);
  assert.equal(browse.questions, true);
  await seedQuestions([]);
});

test('1.0.6 review S4/S5/N8/N9: body attributes are dropped, two loads of one file share its bytes, an unknown size waits, 再試一次 loads at once', async () => {
  await open();
  const files = await fake<{ sha256: string; path: string; name: string }[]>(`fake.addPreviewFiles()`);
  await fake(`fake.unknownSizes = true`);
  await openKb('Example instruments');
  // N8: a file whose size the index does not know is not taken as 0 bytes: it waits for 載入預覽.
  await showFile('x100-response-chart.png');
  await ready(`${text('#preview-large')} === '預覽要先讀取整個檔案。載入預覽' || ${text('#preview-large')} === '預覽要先讀取整個檔案。'`);
  assert.equal(await fake(`fake.byteReads.length`), 0);
  // N9: when the first range fails, 再試一次 loads again at once (not back to 載入預覽).
  await fake(`fake.jobFailure = { op: 'raw-bytes', code: 'raw-missing' }`);
  await click('#preview-load');
  await ready(`${text('#preview-error')} === '讀不到這個檔案，它可能已經不在知識庫裡。'`, 30_000);
  await click('#preview-retry');
  await ready(`Boolean(document.querySelector('#preview-image'))`, 30_000);
  assert.ok(!await frame.dom(`Boolean(document.querySelector('#preview-large'))`));
  // S4: the HTML frame's body carries none of the file's body attributes.
  await showFile('x100-overview.html');
  await click('#preview-load');
  await ready(`Boolean(document.querySelector('#preview-html'))`, 30_000);
  const srcdoc = await frame.dom<string>(`document.querySelector('#preview-html').srcdoc`);
  assert.match(srcdoc, /<body><h1>X100 overview<\/h1>/);
  assert.doesNotMatch(srcdoc, /onload|background: red|synthetic-body|postMessage/);
  // S5: two loads of the same file at once both resolve to its bytes (the second never rebuilds it from nothing).
  const pdf = files.find(file => file.name === 'x100-datasheet.pdf')!;
  const loads = await frame.evaluate<[number, number, boolean, boolean]>(`(async () => {
    const bytes = await import('./rawbytes.js');
    const item = ${JSON.stringify({ sha256: pdf.sha256, path: pdf.path })};
    const [a, b] = await Promise.all([bytes.loadBytes('example-instruments', item), bytes.loadBytes('example-instruments', item)]);
    return [a.length, b.length, a.some(value => value !== 0), b.some(value => value !== 0)];
  })()`);
  assert.equal(loads[0], loads[1]);
  assert.ok(loads[0] > 0);
  assert.deepEqual(loads.slice(2), [true, true]);
});

// ---- Knowledge 1.0.6, second review ----

test('1.0.6 second review #5/#7: no time limit, 取消 and a new query stop a running query; a late export never lands on a newer result', async () => {
  await openDatabase();
  await click('#db-tab-query');
  await ready(`Boolean(document.querySelector('#db-sql'))`);
  const runQuery = async (sql: string) => {
    await type('#db-sql', sql);
    await click('#db-run');
  };
  const cancels = () => fake<number>(`fake.calls.filter(call => call.method === 'jobs.cancel').length`);
  // The held query's job has started in the (fake) worker.
  const holding = async () => {
    for (let tries = 0; tries < 200; tries += 1) {
      if (await fake<boolean>(`[...fake.jobs.values()].some(job => job.watched && String(job.input?.sql).includes('/* hold */'))`)) return;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.fail('the held query did not start');
  };
  // 取消 stops a query that would run on (the worker has no time limit).
  await runQuery('SELECT id FROM cards /* hold */');
  await ready(`Boolean(document.querySelector('#db-query-cancel'))`, 10_000);
  await holding();
  assert.equal(await frame.dom(`document.querySelector('#db-run').disabled`), false, 'a new query can be run meanwhile');
  const before = await cancels();
  await click('#db-query-cancel');
  await ready(`${text('#db-query-error')} === '已取消，知識庫沒有改變。'`, 10_000);
  assert.equal(await cancels(), before + 1);
  // A new query cancels the one still running, and only the new answer is drawn.
  await runQuery('SELECT id FROM cards /* hold */');
  await ready(`Boolean(document.querySelector('#db-query-cancel'))`, 10_000);
  await holding();
  await runQuery('SELECT id, title FROM cards');
  await ready(`${text('#db-query-note')} === '結果（1–3）'`, 30_000);
  assert.equal(await cancels(), before + 2);
  assert.ok(!await frame.dom(`Boolean(document.querySelector('#db-query-error'))`), 'the cancelled query draws nothing');
  assert.equal(await fake(`fake.jobs.size`), 0, 'no job left running');
  // #7: an export still saving when the next query is run marks only its own result.
  await fake(`fake.downloadDelay = 800`);
  await click('#db-export-json');
  await runQuery('SELECT * FROM meta');
  await ready(`${text('#db-query-note')} === '結果（1–3）' && !document.querySelector('#db-query-running')`, 30_000);
  await new Promise(resolve => setTimeout(resolve, 1000));
  assert.equal(await fake(`fake.downloads.length`), 1, 'the export was saved');
  assert.ok(!await frame.dom(`Boolean(document.querySelector('#db-export-note'))`), 'the newer result shows no export note');
  await fake(`fake.downloadDelay = 0`);
});

test('1.0.6 second review #3: a card too large for the worker frame says so and opens the whole file, never an empty card', async () => {
  await open();
  await openKb('Example instruments');
  await tab('edition');
  await ready(`Boolean(document.querySelector('#card-list'))`);
  const openCard = async () => {
    await frame.dom(`document.getElementById('card-panel')?.remove()`);
    await click('#card-list [data-card="x100-calibration-interval"]');
    await ready(`Boolean(document.querySelector('#card-view'))`, 10_000);
  };
  // Cut by pageops.fit_card: the sections it kept, the notice, and the whole file.
  await fake(`fake.cardAnswer = card => ({ ...card, header: {}, cut: 90000, file: 'cards/' + card.id + '.md',
    sections: card.sections.map((section, index) => index ? { ...section, body: section.body.slice(0, 5) } : section) })`);
  await openCard();
  assert.equal(await read('#card-size'), '這張卡片內容很長，這裡只顯示前面一部分。 開啟完整卡片檔案');
  assert.ok((await read('#card-view')).includes('摘要'), 'the kept sections are shown');
  await click('#card-open-file');
  assert.deepEqual(await fake(`fake.opened.at(-1)`), { target: 'repo-file', id: 'example-instruments', path: 'cards/x100-calibration-interval.md' });
  // Stripped by fit_card (nothing but the id and title fit).
  await fake(`fake.cardAnswer = card => ({ id: card.id, title: card.title, origin: card.origin, stripped: true, file: 'cards/' + card.id + '.md' })`);
  await openCard();
  assert.equal(await read('#card-size'), '這張卡片太大，無法在這裡顯示內容。 開啟完整卡片檔案');
  assert.equal(await read('#card-panel-title'), 'X100 calibration interval');
  // Stripped by dispatch._fit (lists replaced by their lengths): the same notice, not an empty card.
  await fake(`fake.cardAnswer = card => ({ id: card.id, title: card.title, origin: card.origin, sectionsCount: 3, tagsCount: 2, details: 'result.json' })`);
  await openCard();
  assert.equal(await read('#card-size'), '這張卡片太大，無法在這裡顯示內容。 開啟完整卡片檔案');
  await click('#card-open-file');
  assert.equal(await fake(`fake.opened.at(-1).path`), 'cards/x100-calibration-interval.md');
  await fake(`fake.cardAnswer = null`);
  await openCard();
  assert.ok(!await frame.dom(`Boolean(document.querySelector('#card-size'))`), 'a card that fits has no notice');
});

test('1.0.6 second review #6: the start-wait line is cleared when the wait ends in an error', async () => {
  await open();
  const heard = await frame.evaluate<Array<number | null>>(`(async () => {
    const { createCore } = await import('./core.js');
    let calls = 0;
    const oep = { on() {}, async call(method) {
      if (method !== 'jobs.start') return null;
      calls += 1;
      throw Object.assign(new Error('busy'), { code: calls === 1 ? 'runtime-busy' : 'runtime-forbidden' });
    } };
    const core = createCore(oep);
    const heard = [];
    core.onWaiting(seconds => heard.push(seconds));
    await core.job({ input: { op: 'summary' } }).catch(() => {});
    return heard;
  })()`);
  assert.deepEqual(heard, [null, 0]);
});

test('1.0.6 second review #8: a service failure after 建立 stays on screen when the page is drawn again', async () => {
  await open();
  await click('#new-kb');
  await ready(`document.querySelector('#create-dialog')?.open`);
  await type('#create-name', 'Example probes');
  await frame.dom(`(() => { const radio = document.querySelector('#create-dialog input[value="service"]'); radio.checked = true; radio.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await fake(`fake.remoteRefusal = { code: 'service-unreachable' }`);
  await click('#create-submit');
  const failed = '知識庫已建立在這台電腦，但沒有放到知識服務：連不上知識服務。請確認網路後再試。存在『這台電腦』的知識庫不受影響。';
  await ready(`${text('#kb-title')} === 'Example probes' && ${text('#kb-error')} === ${JSON.stringify(failed)}`, 30_000);
  // Another tab redraws the whole screen: the message is still there.
  await tab('ingest');
  await tab('raw');
  assert.equal(await read('#kb-error'), failed);
  assert.equal(await frame.dom(`document.querySelector('#kb-error').hidden`), false);
});

test('1.0.6 second review #10: stage 2 shows each file\'s outcome right after its name', async () => {
  await open();
  await openKb('Example instruments');
  await fake(`fake.picks.push({ names: ['good-notes.pdf', 'bad-notes.pdf', 'empty-notes.pdf'] })`);
  await click('#raw-files');
  await click('#run-raw');
  await ready(`${text('#kb-note')}.startsWith('已存入 3 個檔案')`, 30_000);
  await tab('ingest');
  await click('#run-ingest');
  await ready(`Boolean(document.querySelector('#ingest-files li')) && document.querySelector('#progress')?.hidden !== false`, 30_000);
  const gaps = await frame.dom<number[]>(`[...document.querySelectorAll('#ingest-files li')].map(item => {
    const [name, outcome] = item.querySelectorAll('span');
    return Math.round(outcome.getBoundingClientRect().left - name.getBoundingClientRect().right);
  })`);
  assert.equal(gaps.length, 3);
  for (const gap of gaps) assert.ok(gap >= 0 && gap < 40, 'the outcome follows the name: ' + gaps.join(', '));
});

test('1.0.6 re-check: 取消 while jobs.start is still answering cancels the job, and the next query runs', async () => {
  await openDatabase();
  await click('#db-tab-query');
  await ready(`Boolean(document.querySelector('#db-sql'))`);
  await fake(`fake.startDelay = 600`);
  const before = await fake<number>(`fake.calls.filter(call => call.method === 'jobs.cancel').length`);
  await type('#db-sql', 'SELECT id FROM cards /* hold */');
  await click('#db-run');
  // jobs.start has been asked and not answered yet.
  for (let tries = 0; tries < 100 && !await fake<boolean>(`fake.calls.some(call => call.method === 'jobs.start' && String(call.params.input?.sql).includes('/* hold */'))`); tries += 1) {
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.equal(await fake(`fake.jobs.size`), 0, 'the start is still pending');
  await click('#db-query-cancel');
  await ready(`${text('#db-query-error')} === '已取消，知識庫沒有改變。'`, 10_000);
  assert.equal(await fake(`fake.calls.filter(call => call.method === 'jobs.cancel').length`), before + 1, 'jobs.cancel was sent');
  await fake(`fake.startDelay = 0`);
  await type('#db-sql', 'SELECT id, title FROM cards');
  await click('#db-run');
  await ready(`${text('#db-query-note')} === '結果（1–3）'`, 10_000);
  assert.equal(await fake(`fake.jobs.size`), 0, 'the held query is not left running');
});

test('1.0.6 re-check: a cancel ends the wait for a busy start at once', async () => {
  await open();
  const [code, ms] = await frame.evaluate<[string, number]>(`(async () => {
    const { createCore } = await import('./core.js');
    const oep = { on() {}, async call(method) {
      if (method === 'jobs.start') throw Object.assign(new Error('busy'), { code: 'runtime-busy' });
      return null;
    } };
    const core = createCore(oep);
    const controller = new AbortController();
    const began = performance.now();
    setTimeout(() => controller.abort(), 100);
    const error = await core.job({ input: { op: 'summary' } }, { signal: controller.signal }).then(() => null, error => error);
    return [error?.name ?? String(error), performance.now() - began];
  })()`);
  assert.equal(code, 'AbortError');
  assert.ok(ms < 800, 'ended in ' + Math.round(ms) + ' ms, not after the 1.5 s pause');
});
