import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { startRuntime } from '../../apps/launcher/src/runtime.ts';
import { chromium } from './chromium.ts';
import { selectLocale } from './gui-locales.ts';
import { completion, type WireRequest } from './synthetic-completion.ts';
import { dataDirectory } from './test-data.ts';
import { waitForFixtureBroker } from './web-api.ts';

test('Chromium sends a pasted PNG and omits a removed attachment in both locales and layouts', async () => {
  const root = join(dataDirectory(), 'img');
  const audit = join(root, 'run');
  mkdirSync(audit, { recursive: true });
  const alias = 'synthetic-composer';
  const url = 'http://example.invalid/v1';
  const reply = 'SYNTHETIC_IMAGE_RECEIVED';
  let received: unknown;
  const fakeModel: typeof fetch = async (target, init) => {
    if (String(target) === url + '/models') return Response.json({ data: [{ id: alias }] });
    const { model, messages } = JSON.parse(String(init?.body)) as WireRequest;
    received = messages.findLast(({ role }) => role === 'user')?.content;
    return completion(model, [{ role: 'assistant', content: reply }], 'stop');
  };
  const runtime = await startRuntime(audit, { url, key: randomUUID(), alias, fetch: fakeModel, isolatedJob: true }, join(root, 'profile'));
  try {
    const web = await startAdapter(root, runtime, () => {}, true);
    try {
      const page = await chromium(join(root, 'br'));
      try {
        await page.command('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
        await page.command('Page.navigate', { url: web.pairURL() });
        await page.ready("document.querySelector('#new-session')?.disabled === false && location.hash === ''");
        for (const locale of ['zh-TW', 'en'] as const) {
          for (const width of [390, 1440]) {
            await page.command('Emulation.setDeviceMetricsOverride', { width, height: 890, deviceScaleFactor: 1, mobile: false });
            await selectLocale(page, locale);
            const active = "document.querySelector('[aria-current=true][data-session]')?.dataset.session";
            const previous = await page.evaluate(active);
            await page.evaluate("document.querySelector('#new-session').click()");
            await page.ready(`${active} && ${active} !== ${JSON.stringify(previous)} && !document.querySelector('#pick').disabled`);
            const session = await page.evaluate<string>(active);
            await waitForFixtureBroker(runtime.client, join(root, 'model-work', session));
            received = undefined;
            const source = await page.evaluate<string>(`(() => {
              const canvas = document.createElement('canvas');
              canvas.width = canvas.height = 20;
              canvas.getContext('2d').fillRect(0, 0, 20, 20);
              const source = canvas.toDataURL('image/png');
              const clipboardData = new DataTransfer();
              const png = Uint8Array.from(atob(source.split(',')[1]), char => char.charCodeAt(0));
              clipboardData.items.add(new File([png], 'image.png', { type: 'image/png' }));
              clipboardData.items.add(new File(['SYNTHETIC_REMOVED_CONTENT'], 'omit.txt', { type: 'text/plain' }));
              const prompt = document.querySelector('#prompt');
              prompt.focus();
              prompt.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
              return source;
            })()`);
            const image = "document.querySelector('#composer-attachment-chips li:has([title$=\".png\"])')";
            const omit = "document.querySelector('#composer-attachment-chips li:has([title=\"omit.txt\"])')";
            const count = (value: number) => locale === 'zh-TW' ? `已選附件 ${value}` : `Selected attachments: ${value}`;
            const counter = "document.querySelector('#manage-attachments').textContent";
            await page.ready(`${image}?.querySelector('img')?.naturalWidth === 20 && ${omit}`);
            const thumbnailWidth = await page.evaluate<number>(`${image}.querySelector('img').getBoundingClientRect().width`);
            assert.ok(thumbnailWidth >= 64 && thumbnailWidth <= 96, 'the composer shows a readable thumbnail');
            assert.equal(await page.evaluate(counter), count(2));
            assert.equal(await page.evaluate("getComputedStyle(document.documentElement).colorScheme"), 'dark');
            assert.equal(await page.evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
            assert.match(await page.evaluate<string>(`${image}.querySelector('button').title`),
              locale === 'zh-TW' ? /^貼上的圖片-\d{8}-\d{6}\.png$/ : /^pasted-image-\d{8}-\d{6}\.png$/);
            if (process.platform === 'win32') {
              // An NTFS access-time update changes ctime even when the PNG and its mtime are untouched.
              const id = await page.evaluate<string>(`${image}.dataset.attachment`);
              const path = join(root, 'sessions', session, 'attachments', id + '.source');
              const before = lstatSync(path, { bigint: true });
              execFileSync(process.env.OEP_PYTHON || 'python', ['-I', '-B', '-c',
                'import os, sys; path = sys.argv[1]; stat = os.stat(path); os.utime(path, ns=(stat.st_atime_ns - 120_000_000_000, stat.st_mtime_ns))',
                path], { windowsHide: true });
              const after = lstatSync(path, { bigint: true });
              assert.equal(after.mtimeNs, before.mtimeNs);
              assert.notEqual(after.ctimeNs, before.ctimeNs);
            }
            await page.evaluate(`${image}.querySelector('button').click()`);
            await page.ready("!document.querySelector('#chat-files').hidden && document.querySelector('#file-preview > div:not([hidden]) img')?.naturalWidth === 20");
            const remove = `${omit}.querySelector('button:last-child')`;
            const imageRemove = `${image}.querySelector('button:last-child')`;
            const label = locale === 'zh-TW' ? '移除附件：' : 'Remove attachment: ';
            assert.equal(await page.evaluate(`${remove}.textContent`), '×');
            assert.equal(await page.evaluate(`${remove}.getAttribute('aria-label')`), label + 'omit.txt');
            assert.equal(await page.evaluate(`${imageRemove}.getAttribute('aria-label')`),
              label + await page.evaluate(`${image}.querySelector('button').title`));
            await page.evaluate(`document.querySelector('#close-files').click(); ${remove}.focus()`);
            assert.equal(await page.evaluate(`document.activeElement === ${remove}`), true);
            const enter = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 };
            await page.command('Input.dispatchKeyEvent', { type: 'keyDown', text: '\r', ...enter });
            await page.command('Input.dispatchKeyEvent', { type: 'keyUp', ...enter });
            await page.ready(`!${omit}`);
            assert.equal(await page.evaluate(counter), count(1));
            assert.equal(await page.evaluate(`document.activeElement === ${imageRemove}`), true);
            await page.evaluate(`document.querySelector('#prompt').value = 'SYNTHETIC_PASTED_IMAGE';
              document.querySelector('#composer').requestSubmit();`);
            await page.ready(`document.querySelector('#messages').textContent.includes('${reply}') ||
              document.querySelector('[aria-current=true][data-session][data-phase=failed]')`, 60_000);
            assert.equal(await page.evaluate("document.querySelector('#error').innerText"), '');
            assert.ok(Array.isArray(received), 'The synthetic model received a multipart message');
            const images = received.filter(part => part.type === 'image_url').map(part => part.image_url.url);
            assert.deepEqual(images, [source], 'The synthetic model received the exact PNG bytes as an image');
            assert.ok(!JSON.stringify(received).includes('SYNTHETIC_REMOVED_CONTENT'));
            const names = await page.evaluate<string[]>(`fetch('/api/sessions/${session}/state').then(response => response.json())
              .then(state => state.attachments.map(file => file.name))`);
            assert.equal(names.length, 1);
            assert.doesNotMatch(names[0], /omit\.txt/);
            assert.equal(await page.evaluate(counter), count(0));
            assert.equal(await page.evaluate("document.querySelector('#composer-attachment-chips').hidden"), true);
          }
        }
      } finally { await page.close(); }
    } finally { await web.close(); }
  } finally {
    assert.equal((await runtime.stop()).orphans, 0);
  }
});
