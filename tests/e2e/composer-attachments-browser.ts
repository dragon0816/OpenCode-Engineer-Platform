import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { until } from '../../scripts/phase0/probe-http.ts';
import { benchmarkJson, benchmarkNames } from '../fixtures/benchmark-upload.ts';
import type { chromium } from './chromium.ts';
import { selectLocale } from './gui-locales.ts';

type Page = Awaited<ReturnType<typeof chromium>>;
const gif = 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const hint = "document.querySelector('#drop-hint')";
const prompt = "document.querySelector('#prompt')";
const status = "document.querySelector('#upload-status')";
const picker = "document.querySelector('#file-input')";

type ReferenceFixtures = { pasted: string; folder: string; pdf: string; html: string; large: string; unsupported: string };

export async function verifyLocalReferences(page: Page, files: ReferenceFixtures, click: (selector: string) => Promise<void>,
  selectNative: (paths: string[]) => void, registerReferences: (paths: string[], confidential: string) => Promise<void>) {
  const chip = (name: string, kind: 'upload' | 'reference') =>
    '#composer-attachment-chips [data-kind="' + kind + '"]:has(button[title$="' + name + '"])';
  const element = (selector: string) => 'document.querySelector(' + JSON.stringify(selector) + ')';
  const expectChip = async (name: string, kind: 'upload' | 'reference', label: string) => {
    const target = element(chip(name, kind));
    await page.ready(target + '?.checkVisibility()');
    assert.equal(await page.evaluate(target + ".querySelector('small').textContent"), label);
    assert.equal(await page.evaluate(target + '?.compareDocumentPosition(' + prompt + ')'), 4);
  };
  const attachMenu = async (kind: 'file' | 'folder', labels: readonly string[], selected: string[]) => {
    selectNative(selected);
    assert.equal(await page.evaluate("document.querySelector('#pick').textContent"), labels[0]);
    assert.equal(await page.evaluate("document.querySelector('#reference-picker')"), null);
    await click('#pick');
    assert.deepEqual(await page.evaluate("[...document.querySelectorAll('#attach-menu [role=menuitem]')].map(button => button.textContent)"),
      labels.slice(1));
    assert.equal(await page.evaluate("document.querySelector('#pick').getAttribute('aria-expanded')"), 'true');
    assert.equal(await page.evaluate("document.querySelector('#attach-menu').checkVisibility()"), true);
    await click('#attach-' + kind);
    assert.equal(await page.evaluate("document.querySelector('#pick').getAttribute('aria-expanded')"), 'false');
  };
  try {
    for (const width of [390, 1440]) {
      await page.command('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
      await page.ready('innerWidth === ' + width);
      for (const locale of ['zh-TW', 'en'] as const) {
        await selectLocale(page, locale);
        const labels = locale === 'en' ? ['Attach', 'File', 'Folder', 'Uploaded', 'Local reference'] : ['附加', '檔案', '資料夾', '已上傳', '引用本機'];
        await attachMenu('file', labels, [files.pdf, files.large, files.unsupported]);
        for (const [name, kind, label] of [
          ['reference-pdf.pdf', 'upload', labels[3]], ['oversized.csv', 'reference', labels[4]], ['unsupported.bin', 'reference', labels[4]],
        ] as const) await expectChip(name, kind, label);
        const localPath = await page.evaluate<string>(element(chip('oversized.csv', 'reference')) + '.firstElementChild.title');
        assert.equal(localPath, files.large);
        const preview = chip('reference-pdf.pdf', 'upload') + ' button:first-child';
        await click(preview);
        await page.ready("document.querySelector('#file-preview > div:not([hidden]) .pdf-paper')?.dataset.rendered === '1'");
        await click('#close-files');
        await attachMenu('folder', labels, [files.folder]);
        await expectChip('synthetic folder', 'reference', labels[4]);
        await click(chip('synthetic folder', 'reference') + ' button:first-child');
        await page.ready("document.querySelector('#file-preview > div:not([hidden]) .preview-body p')?.textContent === " +
          JSON.stringify(locale === 'en' ? 'No available entries in this folder.' : '此資料夾沒有可讀取的項目。'));
        await click('#close-files');
        for (const [name, kind] of [
          ['reference-pdf.pdf', 'upload'], ['oversized.csv', 'reference'], ['unsupported.bin', 'reference'], ['synthetic folder', 'reference'],
        ] as const) {
          const selector = chip(name, kind);
          const id = await page.evaluate<string>(element(selector) + '.dataset.attachment');
          await click(selector + ' button:last-child');
          assert.equal(await page.evaluate(element(selector)), null);
          assert.equal(await page.evaluate(element('#attachments [data-attachment="' + id + '"] input') + '.checked'), false);
        }
        assert.equal(await page.evaluate("document.querySelector('#composer-attachment-chips').hidden"), true);
      }
    }
    const clip = [files.pasted, files.large, files.folder].map(path => '"' + path + '"').join('\r\n');
    assert.equal(await page.evaluate(`(() => {
      const prompt = ${prompt};
      prompt.value = 'Synthetic instructions\n';
      prompt.focus();
      prompt.setSelectionRange(prompt.value.length, prompt.value.length);
      const data = new DataTransfer();
      data.setData('text/plain', ${JSON.stringify(clip)});
      return !prompt.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }));
    })()`), true);
    assert.equal(await page.evaluate("document.querySelector('#attach-pasted-paths').textContent"), 'Attach pasted paths');
    await click('#attach-pasted-paths');
    await expectChip('pasted-reference.json', 'upload', 'Uploaded');
    await expectChip('oversized.csv', 'reference', 'Local reference');
    await expectChip('synthetic folder', 'reference', 'Local reference');
    assert.equal(await page.evaluate(prompt + '.value'), 'Synthetic instructions\n');
    await click(chip('pasted-reference.json', 'upload') + ' button:first-child');
    await page.ready("document.querySelector('#file-preview pre')?.textContent.includes('Synthetic JSON preview')");
    await click('#close-files');

    const drop = async (path: string, name: string, kind: 'upload' | 'reference') => {
      const at = await page.evaluate<{ x: number; y: number }>("(() => {const box = " + prompt +
        ".getBoundingClientRect(); return {x: Math.floor(box.x + box.width / 2), y: Math.floor(box.y + box.height / 2)};})()");
      selectNative([path]);
      const data = { items: [], files: [path], dragOperationsMask: 1 };
      for (const type of ['dragEnter', 'dragOver', 'drop']) await page.command('Input.dispatchDragEvent', { type, ...at, data });
      await expectChip(name, kind, kind === 'upload' ? 'Uploaded' : 'Local reference');
      await click(chip(name, kind) + ' button:last-child');
    };
    await click(chip('synthetic folder', 'reference') + ' button:last-child');
    await click(chip('oversized.csv', 'reference') + ' button:last-child');
    await drop(files.folder, 'synthetic folder', 'reference');
    await drop(files.large, 'oversized.csv', 'reference');
    await drop(files.pdf, 'reference-pdf.pdf', 'upload');

    selectNative([files.large]);
    assert.equal(await page.evaluate("(() => {const data = new DataTransfer(); data.items.add(new File([" +
      "new Uint8Array(20 * 1024 * 1024 + 1)], 'oversized.csv', {type: 'text/csv'})); return !" + prompt +
      ".dispatchEvent(new ClipboardEvent('paste', {bubbles:true, cancelable:true, clipboardData:data}));})()"), true);
    await expectChip('oversized.csv', 'reference', 'Local reference');
    assert.equal(await page.evaluate("document.querySelector('#error').hidden"), true);

    await registerReferences([files.pasted, files.pdf, files.html], files.pasted);
    for (const [name, check] of [
      ['pasted-reference.json', "document.querySelector('#file-preview pre')?.textContent.includes('Synthetic JSON preview')"],
      ['reference-pdf.pdf', "document.querySelector('#file-preview > div:not([hidden]) .pdf-paper')?.dataset.rendered === '1'"],
      ['reference-report.html', "document.querySelector('#file-preview > div:not([hidden]) iframe.html-preview')?.dataset.loaded === 'true'"],
    ]) {
      const resource = '#chat-resources .reference-chip[title$="' + name + '"]';
      await page.ready(element(resource));
      await click(resource);
      await page.ready(check);
      await click('#close-files');
    }
    await attachMenu('file', ['Attach', 'File', 'Folder'], [files.pasted]);
    await expectChip('pasted-reference.json', 'reference', 'Local reference');
    assert.equal(await page.evaluate("document.querySelectorAll('#attachments label:not(.reference-chip)').length > 0 && " +
      "[...document.querySelectorAll('#attachments label:not(.reference-chip)')].filter(label => label.textContent === 'pasted-reference.json').length"), 1);
    await page.evaluate(prompt + ".value = ''");
  } finally {
    selectNative([]);
    await selectLocale(page, 'zh-TW');
    await page.command('Emulation.clearDeviceMetricsOverride');
  }
  console.log('Attachment routing passed in Chromium (native picker, pasted paths, previews, file and folder drops, both locales and widths).');
}

const paste = (page: Page, name: string, content: string | number[], type: string) => page.evaluate(`(() => {
  const data = new DataTransfer();
  const content = ${JSON.stringify(content)};
  data.items.add(new File([typeof content === 'string' ? content : Uint8Array.from(content)],
    ${JSON.stringify(name)}, { type: ${JSON.stringify(type)} }));
  return !${prompt}.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }));
})()`);

export async function verifyBenchmarkUploads(page: Page, audit: string, click: (selector: string) => Promise<void>) {
  const { root } = await page.command<{ root: { nodeId: number } }>('DOM.getDocument');
  const { nodeId } = await page.command<{ nodeId: number }>('DOM.querySelector', { nodeId: root.nodeId, selector: '#file-input' });
  const rows = (name: string) =>
    `[...document.querySelectorAll('#attachments li')].filter(row => row.querySelector('label').textContent === ${JSON.stringify(name)})`;
  const expectBenchmark = async (name: string, count: number) => {
    const selected = `${rows(name)}.filter(row => row.querySelector('input').checked && row.querySelector('[data-classification="unclassified"]')).length`;
    await page.ready(`${selected} === ${count} || !document.querySelector('#error').hidden`);
    assert.equal(await page.evaluate<number>(selected), count, await page.evaluate<string>("document.querySelector('#error').textContent"));
    assert.match(await page.evaluate<string>(`${status}.textContent`), /已上傳 1/);
    assert.equal(await page.evaluate("document.querySelector('#error').hidden"), true);
  };
  await page.evaluate(`${picker}.addEventListener('click', event => {
    const input = event.currentTarget;
    input.dataset.observedPickerClicks = Number(input.dataset.observedPickerClicks ?? 0) + 1;
  });`);
  const openPicker = async () => {
    const count = await page.evaluate<number>(`Number(${picker}.dataset.observedPickerClicks ?? 0)`);
    if (process.platform === 'win32') await page.evaluate(`${picker}.click()`);
    else { await click('#pick'); await click('#attach-file'); }
    assert.equal(await page.evaluate<number>(`Number(${picker}.dataset.observedPickerClicks)`), count + 1);
  };
  await page.command('Page.setInterceptFileChooserDialog', { enabled: true });
  try {
    for (const name of benchmarkNames) {
      let count = 0;
      for (const type of ['', 'application/json']) {
        assert.equal(await paste(page, name, benchmarkJson, type), true);
        await expectBenchmark(name, ++count);
        const data = `const data = new DataTransfer();
          data.items.add(new File([${JSON.stringify(benchmarkJson)}], ${JSON.stringify(name)}, { type: ${JSON.stringify(type)} }));`;
        assert.equal(await page.evaluate(`(() => {
          ${data}
          return !${prompt}.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }));
        })()`), true);
        await expectBenchmark(name, ++count);
        await openPicker();
        await page.evaluate(`(() => {
          ${data}
          ${picker}.files = data.files;
          ${picker}.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        await expectBenchmark(name, ++count);
      }
      const path = join(audit, name);
      writeFileSync(path, benchmarkJson);
      await openPicker();
      await page.command('DOM.setFileInputFiles', { nodeId, files: [path] });
      await expectBenchmark(name, ++count);
      await page.evaluate(`${rows(name)}.forEach(row => row.querySelector('input').click())`);
    }
  } finally { await page.command('Page.setInterceptFileChooserDialog', { enabled: false }); }
  const diagnosticFile = join(audit, 'web-uploads.jsonl');
  const failure = async (name: string, error: string, message: string, code: string) => {
    const read = `void Object.defineProperty(File.prototype, 'arrayBuffer', {
      configurable: true, value: () => Promise.reject(${error})
    });`;
    await page.evaluate(read);
    try { assert.equal(await paste(page, name, benchmarkJson, ''), true); }
    finally { await page.evaluate("delete File.prototype.arrayBuffer"); }
    await page.ready(`!document.querySelector('#error').hidden &&
      document.querySelector('#error').textContent.includes(${JSON.stringify(name + ' · ' + message)})`);
    assert.equal(await page.evaluate(`${rows(name)}.length`), 0);
    await until(async () => {
      if (!existsSync(diagnosticFile)) return;
      const entries = readFileSync(diagnosticFile, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
      const entry = entries.find((entry) => entry.code === code);
      if (!entry) return;
      assert.deepEqual(entry, { event: 'attachment-upload-failed', code, at: new Date(entry.at).toISOString() });
      return true;
    });
  };
  await failure('unreadable (1).json', 'new DOMException("synthetic private path", "NotReadableError")',
    '無法讀取這個檔案。請確認檔案仍可存取，再重新附加。', 'upload-client-file-read');
  await selectLocale(page, 'en');
  await page.ready(`document.querySelector('#error').textContent.includes("Couldn’t read this file. Check that it’s accessible and attach it again.")`);
  await selectLocale(page, 'zh-TW');
  await failure('unexpected (1).json', 'new Error("合成私密錯誤")', 'OEP 無法完成操作。請稍後再試。', 'upload-client-unexpected');
  const retry = '合成重試 (1).json';
  assert.equal(await paste(page, retry, benchmarkJson, 'application/json'), true);
  await expectBenchmark(retry, 1);
  await page.evaluate(`${rows(retry)}[0].querySelector('input').click()`);
  console.log('Benchmark JSON uploads and upload diagnostics passed in Chromium (paste, drop and file picker).');
}

export async function verifyComposerAttachments(page: Page, audit: string, capture: boolean, captureEngineering: boolean) {
  const attachment = (name: string) =>
    `[...document.querySelectorAll('#attachments li')].find(row => row.querySelector('label').textContent === ${JSON.stringify(name)})`;
  const resource = (name: string) =>
    `[...document.querySelectorAll('#chat-resources button')].find(button => button.textContent === ${JSON.stringify(name)})`;
  const point = (selector: string) => page.evaluate<{ x: number; y: number }>(`(() => {
    const { left, top, width, height } = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
    return { x: Math.floor(left + width / 2), y: Math.floor(top + height / 2) };
  })()`);
  const drag = async (selector: string, names: string[], text?: string, content = 'Synthetic composer attachment') => {
    const at = await point(selector);
    assert.equal(await page.evaluate(`document.elementFromPoint(${at.x}, ${at.y}).closest(${JSON.stringify(selector)})?.matches(${JSON.stringify(selector)})`), true);
    const files = names.map((name) => {
      const path = join(audit, name);
      writeFileSync(path, content);
      return path;
    });
    const data = { items: text ? [{ mimeType: 'text/plain', data: text }] : [], files, dragOperationsMask: 1 };
    const event = (type: string) => page.command('Input.dispatchDragEvent', { type, ...at, data });
    await event('dragEnter');
    await event('dragOver');
    return () => event('drop');
  };
  const expectHint = async (label: string) => {
    assert.equal(await page.evaluate(`${hint}.checkVisibility() && ${hint}.textContent === ${JSON.stringify(label)}`), true);
    assert.equal(await page.evaluate(`(() => {
      const box = ${hint}.getBoundingClientRect();
      return box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight &&
        getComputedStyle(${hint}).pointerEvents === 'none' &&
        ['#drop', '#messages'].every(selector => getComputedStyle(document.querySelector(selector)).outlineStyle === 'dashed');
    })()`), true);
  };
  const expectSelected = async (name: string) => {
    const row = attachment(name);
    await page.ready(`${row}?.querySelector('input').checked && ${row}?.querySelector('[data-classification="unclassified"]')`);
  };
  const preview = async (name: string) => {
    await page.evaluate(`${resource(name)}.click()`);
    await page.ready(`!document.querySelector('#chat-files').hidden &&
      [...document.querySelectorAll('#file-preview > div:not([hidden])')].some(panel =>
        panel.querySelector('h2').textContent === ${JSON.stringify(name)} && panel.querySelector('img')?.naturalWidth > 0)`);
    await page.evaluate("document.querySelector('#close-files').click()");
  };
  const screenshotName = 'composer-drop-hint-zh-TW-narrow.png';
  await page.evaluate(`if (!document.querySelector('#chat-files').hidden) document.querySelector('#close-files').click();
    ${prompt}.value = ''; ${prompt}.focus();`);
  await page.command('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
  try {
    await page.ready("innerWidth === 390 && document.querySelector('#session-sidebar').hidden && !document.querySelector('#pick').disabled");
    const dropOnPrompt = await drag('#prompt', ['drop-textarea.txt']);
    await expectHint('放開以附加檔案');
    if (capture) {
      // Keep the historical turn alert in the test, but omit it from the drop-hint image.
      const hidden = await page.evaluate<boolean>(`(() => {
        const alert = document.querySelector('#error');
        const hidden = alert.hidden;
        alert.hidden = true;
        return hidden;
      })()`);
      try {
        const { data } = await page.command<{ data: string }>('Page.captureScreenshot', { format: 'png' });
        writeFileSync(join('docs', 'validation', 'gui', screenshotName), Buffer.from(data, 'base64'));
      } finally {
        await page.evaluate(`document.querySelector('#error').hidden = ${hidden}`);
      }
    }
    await dropOnPrompt();
    await expectSelected('drop-textarea.txt');
    assert.equal(await page.evaluate(`${status}.textContent.includes('已上傳 1') && !${hint}.checkVisibility() && ${prompt}.value === ''`), true);

    await selectLocale(page, 'en');
    const dropOnMessages = await drag('#messages', ['drop-messages-a.txt', 'drop-messages-b.txt']);
    await expectHint('Release to attach files');
    await dropOnMessages();
    for (const name of ['drop-messages-a.txt', 'drop-messages-b.txt']) await expectSelected(name);
    assert.match(await page.evaluate<string>(`${status}.textContent`), /Upload complete \(files: 2\)/);

    const dropText = await drag('#prompt', [], 'Plain dragged text');
    assert.equal(await page.evaluate(`${hint}.checkVisibility()`), false);
    await dropText();
    await page.ready(`${prompt}.value === 'Plain dragged text'`);

    const canceled = await page.evaluate<boolean>(`(() => {
      const data = new DataTransfer();
      data.setData('text/plain', 'Plain pasted text');
      ${prompt}.focus();
      ${prompt}.select();
      return !${prompt}.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }));
    })()`);
    // Synthetic paste has no browser default action, so assert the app leaves it available to Chromium.
    assert.equal(canceled, false);
    await page.command('Input.insertText', { text: 'Plain pasted text' });
    assert.equal(await page.evaluate(`${prompt}.value`), 'Plain pasted text');

    const pasteImage = (name: string, itemOnly: boolean) => page.evaluate(`(async () => {
      const canvas = document.createElement('canvas');
      canvas.getContext('2d').fillRect(0, 0, 20, 20);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      const data = new DataTransfer();
      data.items.add(new File([blob], ${JSON.stringify(name)}, { type: blob.type }));
      if (${itemOnly}) Object.defineProperty(data, 'files', { value: [] });
      return !${prompt}.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }));
    })()`);
    assert.equal(await pasteImage('image.png', false), true);
    const pastedLabel = `[...document.querySelectorAll('#attachments label')].find(label => label.textContent.startsWith('pasted-image-'))`;
    await page.ready(pastedLabel);
    const englishName = await page.evaluate<string>(`${pastedLabel}.textContent`);
    assert.match(englishName, /^pasted-image-\d{8}-\d{6}\.png$/);
    await expectSelected(englishName);
    assert.equal(await page.evaluate(`${prompt}.value`), 'Plain pasted text');
    await preview(englishName);

    await selectLocale(page, 'zh-TW');
    assert.equal(await pasteImage('', true), true);
    const chineseLabel = `[...document.querySelectorAll('#attachments label')].find(label => label.textContent.startsWith('貼上的圖片-'))`;
    await page.ready(chineseLabel);
    assert.match(await page.evaluate<string>(`${chineseLabel}.textContent`), /^貼上的圖片-\d{8}-\d{6}\.png$/);

    assert.equal(await page.evaluate(`(async () => {
      const canvas = document.createElement('canvas');
      const webp = await new Promise(resolve => canvas.toBlob(resolve, 'image/webp'));
      const data = new DataTransfer();
      data.items.add(new File([Uint8Array.from(atob('${gif}'), char => char.charCodeAt(0))], 'paste-photo.gif', { type: 'image/gif' }));
      data.items.add(new File([webp], 'paste-photo.webp', { type: webp.type }));
      data.items.add(new File(['unsupported'], 'paste-unsupported.bin', { type: 'application/octet-stream' }));
      data.setData('text/plain', 'Mixed');
      const prompt = ${prompt};
      prompt.focus();
      prompt.setSelectionRange(0, 5);
      return !prompt.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }));
    })()`), true);
    assert.equal(await page.evaluate(`${prompt}.value`), 'Mixed pasted text');
    for (const name of ['paste-photo.gif', 'paste-photo.webp']) await expectSelected(name);
    await page.ready("!document.querySelector('#error').hidden && document.querySelector('#error').textContent.includes('不支援這種檔案類型。')");
    assert.match(await page.evaluate<string>(`${status}.textContent`), /已上傳 2.*無法附加 1 個檔案/);
    assert.equal(await page.evaluate(`Boolean(${attachment('paste-unsupported.bin')})`), false);
    await selectLocale(page, 'en');
    assert.match(await page.evaluate<string>("document.querySelector('#error').textContent"), /This file type isn’t supported/);
    assert.match(await page.evaluate<string>("document.querySelector('#error').textContent"), /image.*PDF.*Excel.*plain text.*configuration or source code/);
    assert.match(await page.evaluate<string>(`${status}.textContent`), /Could not attach files \(1\)/);
    for (const name of ['paste-photo.gif', 'paste-photo.webp']) await preview(name);

    const json = '{\n  "compilerOptions": { "strict": true }\n}\n';
    const python = 'def sample():\n    return "合成"\n';
    for (const [width, height, layout, locale, pasted, dropped] of [
      [390, 844, 'narrow', 'en', ['tsconfig.json', json, 'application/json'], ['sample.py', python]],
      [1440, 900, 'wide', 'zh-TW', ['sample.py', python, 'text/x-python'], ['tsconfig.json', json]],
    ] as const) {
      await page.command('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
      await page.ready(`innerWidth === ${width}`);
      await selectLocale(page, locale);
      for (const [name, content, type] of [pasted, dropped]) {
        const rows = `[...document.querySelectorAll('#attachments li')].filter(row => row.querySelector('label').textContent === ${JSON.stringify(name)})`;
        const count = await page.evaluate<number>(`${rows}.length`);
        if (type) assert.equal(await paste(page, name, content, type), true);
        else await (await drag('#prompt', [name], undefined, content))();
        await page.ready(`${rows}.length === ${count + 1} && ${rows}.at(-1).querySelector('input').checked &&
          ${rows}.at(-1).querySelector('[data-classification=unclassified]')`);
        await page.evaluate(`[...document.querySelectorAll('#chat-resources button')]
          .filter(button => button.textContent === ${JSON.stringify(name)}).at(-1).click()`);
        await page.ready(`(() => {
          const pre = document.querySelector('#file-preview > div:not([hidden]) pre');
          return pre?.textContent === ${JSON.stringify(content)} && getComputedStyle(pre).fontFamily.includes('monospace');
        })()`);
        if (captureEngineering && name === 'tsconfig.json') {
          const { data } = await page.command<{ data: string }>('Page.captureScreenshot', { format: 'png' });
          writeFileSync(join('docs', 'validation', 'gui', `owner-round2-text-preview-${locale}-${layout}.png`), Buffer.from(data, 'base64'));
        }
        await page.evaluate("document.querySelector('#close-files').click()");
      }
      const rejected = 'binary.json';
      assert.equal(await paste(page, rejected, [0x50, 0x4b, 0x03, 0x04, 0x00], 'application/json'), true);
      const encodingError = locale === 'en' ? 'Text attachments must use UTF-8 encoding.' : '文字附件須使用 UTF-8 編碼。';
      await page.ready(`document.querySelector('#error').textContent.includes(${JSON.stringify(rejected + ' · ' + encodingError)})`);
      assert.equal(await page.evaluate(`Boolean(${attachment(rejected)})`), false);
    }
  } finally {
    await selectLocale(page, 'zh-TW');
    await page.command('Emulation.clearDeviceMetricsOverride');
  }
  console.log('Composer attachments passed in Chromium (zh-TW and en, 390 px and 1440 px).');
}
