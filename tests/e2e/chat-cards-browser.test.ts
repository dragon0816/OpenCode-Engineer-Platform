// Chat message cards (owner request 2026-12-11) in Chromium, in zh-TW and en at 1440 and 390 px: a Workflow card next to
// a collapsed row for another tool, a terminal card whose 「執行」 runs a synthetic PowerShell command in the
// conversation's work folder and shows its output and exit code, a refused command, code cards with line numbers,
// highlighting and collapse, image and PDF previews of attachments, and the user's own message as a card.
// Screenshots go to docs/validation/chat-cards. Synthetic data only.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { chromium } from './chromium.ts';
import { dataDirectory } from './test-data.ts';

const shots = join('docs', 'validation', 'chat-cards');
const longPython = Array.from({ length: 40 }, (_, index) => index === 0 ? 'def synthetic_total(values):' :
  index === 39 ? '    return total' : `    total = ${index}  # synthetic line ${index + 1}`).join('\n');
const blocks: [string, string, string][] = [
  ['markdown', 'md', '# Synthetic title\n\n- first item\n- second item'],
  ['xml', 'html index.html', '<!doctype html>\n<p class="note">Synthetic</p>\n<script>window.syntheticHtmlRan = true</script>'],
  ['yaml', 'yaml title="config.yml"', 'name: synthetic\nsteps:\n  - run: echo synthetic'],
  ['python', 'python app.py', longPython],
  ['javascript', 'js', 'const synthetic = [1, 2, 3];\nconsole.log(synthetic.map(value => value * 2));'],
  ['typescript', 'ts', 'export function synthetic(value: number): string {\n  return String(value);\n}'],
  ['json', 'json', '{\n  "synthetic": true,\n  "count": 3\n}'],
];
const okCommand = 'Write-Output synthetic-ok';
const refusedCommand = "Invoke-Expression 'Write-Output synthetic-refused'";
const reply = 'Synthetic reply with cards.\n\n' + blocks.map(([, fence, body]) => '```' + fence + '\n' + body + '\n```').join('\n\n') +
  '\n\n```powershell\n' + okCommand + '\n```\n\n```powershell\n' + refusedCommand + '\n```\n\n```bash\necho synthetic-bash\n```\n' +
  // A `lang:filename` fence (review 2026-12-11): a YAML card named deploy.yml.
  '\n```yaml:deploy.yml\nname: synthetic-deploy\n```\n';
// A one-page PDF with a line of text, written out so its cross-reference offsets are right.
function syntheticPDF() {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    '', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  const stream = 'BT /F1 24 Tf 40 100 Td (Synthetic PDF) Tj ET';
  objects[3] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  let text = '%PDF-1.4\n';
  const offsets = objects.map((body, index) => {
    const offset = text.length;
    text += `${index + 1} 0 obj\n${body}\nendobj\n`;
    return offset;
  });
  const xref = text.length;
  text += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` + offsets.map(offset => String(offset).padStart(10, '0') + ' 00000 n \n').join('');
  text += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(text, 'latin1').toString('base64');
}

test('chat cards: Workflow card and tool rows, terminal runs, code cards, media previews and the user card', {
  timeout: 600_000, skip: process.platform !== 'win32',
}, async t => {
  const root = dataDirectory();
  let sentAt = 0;
  const tool = (id: string, name: string, output: string) => ({ type: 'tool', id, name,
    time: { created: sentAt + 100, completed: sentAt + 1600 },
    state: { status: 'completed', input: { synthetic: true }, content: [{ type: 'text', text: output }] } });
  const runtime = {
    root, version: '2.3.2', alias: 'synthetic-cards', gatewayCursor: () => 0, gatewaySince: () => [],
    aliases: ['synthetic-cards'], builtInAliases: ['synthetic-cards'], credentialsConfigured: true,
    aliasHealth: () => [{ alias: 'synthetic-cards', healthy: true }],
    checkAliases: async () => true, setTurnBoundary: () => undefined, redact: (value: string) => value,
    endpoint: { request: async () => new Response(null, { status: 503 }) },
    client: {
      session: { create: async (profile: object) => ({ ...profile, id: randomUUID() }) },
      // OpenCode lists the newest message first.
      message: { list: async () => ({ data: sentAt ? [
        { id: 'synthetic-cards-reply', type: 'assistant', time: { created: sentAt + 2000 }, content: [
          tool('synthetic-workflow-tool', 'oep_workflow_run', 'Synthetic workflow finished.'),
          tool('synthetic-other-tool', 'oep_knowledge_ask', 'Synthetic knowledge answer.'),
          { type: 'text', text: reply }] },
        { id: 'synthetic-cards-user', type: 'user', time: { created: sentAt }, text: 'Synthetic request with an image and a PDF.' },
      ] : [] }) },
    },
  } as unknown as Runtime;
  const adapter = await startAdapter(root, runtime, () => {});
  try {
    const browser = await chromium(join(root, 'chat-cards-browser'));
    try {
      const get = (selector: string) => 'document.querySelector(' + JSON.stringify(selector) + ')';
      const visible = (selector: string, timeout?: number) => browser.ready(get(selector) + '?.checkVisibility()', timeout);
      const press = async (selector: string) => {
        const point = await browser.evaluate<{ x: number; y: number }>(`(() => {
          const target = ${get(selector)};
          target.scrollIntoView({ block: 'center' });
          const { left, top, width, height } = target.getBoundingClientRect();
          return { x: left + width / 2, y: top + height / 2 };
        })()`);
        for (const type of ['mousePressed', 'mouseReleased']) {
          await browser.command('Input.dispatchMouseEvent', { ...point, type, button: 'left', clickCount: 1 });
        }
      };
      await browser.command('Page.navigate', { url: adapter.pairURL() });
      await browser.ready("!!document.querySelector('[data-agent=main]')");
      const session = await browser.evaluate<{ status: number; id: string }>(`(async () => {
        const { csrf } = await (await fetch('/api/bootstrap')).json();
        const response = await fetch('/api/projects/default/sessions', { method: 'POST',
          headers: { 'content-type': 'application/json', 'x-oep-csrf': csrf }, body: JSON.stringify({ agent: 'inspector' }) });
        return { status: response.status, id: (await response.json()).id };
      })()`);
      assert.equal(session.status, 201);
      // A synthetic PNG drawn in the page and a one-page PDF, uploaded as the owner's attachments.
      const uploaded = await browser.evaluate<string[]>(`(async () => {
        const { uploadAttachment } = await import('/api.js');
        const canvas = Object.assign(document.createElement('canvas'), { width: 240, height: 160 });
        const draw = canvas.getContext('2d');
        draw.fillStyle = '#2b7a5b'; draw.fillRect(0, 0, 240, 160);
        draw.fillStyle = '#fff'; draw.font = '28px sans-serif'; draw.fillText('Synthetic', 50, 90);
        const png = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
        const pdf = Uint8Array.from(atob(${JSON.stringify(syntheticPDF())}), c => c.charCodeAt(0));
        const path = '/api/sessions/' + ${JSON.stringify(session.id)};
        const image = await uploadAttachment(path, new File([png], 'synthetic-chart.png', { type: 'image/png' }));
        const document_ = await uploadAttachment(path, new File([pdf], 'synthetic-report.pdf', { type: 'application/pdf' }));
        return [image.id, document_.id];
      })()`, AbortSignal.timeout(30_000));
      assert.equal(uploaded.length, 2);
      sentAt = Date.now() + 1000;
      await browser.evaluate(`localStorage.setItem('oep.activeSession', ${JSON.stringify(session.id)})`);
      await browser.command('Emulation.setFocusEmulationEnabled', { enabled: true });

      for (const locale of ['zh-TW', 'en']) for (const width of [1440, 390]) {
        await t.test(`${locale} at ${width} px`, async () => {
          const en = locale === 'en';
          await browser.command('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
          await browser.evaluate(`localStorage.setItem('oep.locale', ${JSON.stringify(locale)}); location.reload()`);
          await browser.ready(`document.documentElement.lang === ${JSON.stringify(locale)}`);
          await visible('#messages .message.user', 30_000);

          // 5. The user's own message is a card, distinct from the assistant's, with its usual actions.
          const user = await browser.evaluate<{ card: boolean; border: string; actions: number; background: string; assistant: string }>(`(() => {
            const user = ${get('#messages .message.user')};
            const assistant = ${get('#messages .message.assistant')};
            return { card: user.classList.contains('user-card'), border: getComputedStyle(user).borderTopStyle,
              actions: user.querySelectorAll('.message-actions button').length,
              background: getComputedStyle(user).backgroundColor, assistant: getComputedStyle(assistant).backgroundColor };
          })()`);
          assert.ok(user.card && user.border === 'solid' && user.actions > 0 && user.background !== user.assistant, JSON.stringify(user));

          // 1. The Workflow keeps its card; the other tool is a closed one-line row that opens on click.
          await visible('#messages .tool-card.workflow-card');
          const row = '#messages .tool-card.tool-row[data-tool="synthetic-other-tool"]';
          const tools = await browser.evaluate<{ workflow: string; row: string; open: boolean; rowHeight: number }>(`({
            workflow: ${get('#messages .tool-card.workflow-card > summary')}.textContent,
            row: ${get(row + ' > summary')}.textContent, open: ${get(row)}.open,
            rowHeight: ${get(row + ' > summary')}.getBoundingClientRect().height })`);
          // OEP's own tools show their localized name; a Workflow card without a Workflow offer names the tool.
          assert.match(tools.workflow, en ? /^Run a Workflow · Done · / : /^執行 Workflow · 完成 · /);
          assert.match(tools.row, en ? /^Ask the knowledge base · Done · 1\.5 s$/ : /^查詢知識庫 · 完成 · 1\.5 秒$/);
          assert.equal(tools.open, false);
          // One line: 40 px touch targets at narrow widths, smaller at desktop widths.
          assert.ok(tools.rowHeight <= (width < 520 ? 48 : 32), JSON.stringify(tools));
          await press(row + ' > summary');
          await browser.ready(`${get(row)}.open && ${get(row + ' .tool-details')}.textContent.includes('Synthetic knowledge answer.')`);
          await press(row + ' > summary');

          // 3. Code cards per language: header, line numbers, highlighting, horizontal scroll and collapse.
          for (const [language, fence, body] of blocks) {
            const card = `#messages .code-card[data-language="${language}"]`;
            await visible(card);
            const lines = body.split('\n').length;
            const info = await browser.evaluate<{ language: string; file: string; numbers: string; text: string; wrap: string }>(`(() => {
              const card = ${get(card)};
              return { language: card.querySelector('.code-card-language').textContent,
                file: card.querySelector('.code-card-file')?.textContent ?? '', numbers: card.querySelector('.code-card-lines').textContent,
                text: card.querySelector('.code-card-source').textContent, wrap: getComputedStyle(card.querySelector('.code-card-source')).whiteSpace };
            })()`);
            assert.equal(info.numbers, Array.from({ length: lines }, (_, index) => index + 1).join('\n'), fence);
            assert.equal(info.text, body, fence);
            assert.equal(info.wrap, 'pre', fence);
            const named = /\b(index\.html|config\.yml|app\.py)\b/.exec(fence)?.[1] ?? '';
            assert.equal(info.file, named, fence);
            assert.equal(await browser.evaluate(get(card + ' .code-card-copy') + '.textContent'), en ? 'Copy' : '複製');
            assert.equal(await browser.evaluate(get(card + ' .code-card-download') + '.getAttribute("aria-label")'),
              (en ? 'Download ' : '下載 ') + (named || 'snippet.' + { markdown: 'md', javascript: 'js', typescript: 'ts', json: 'json' }[language]));
          }
          // Highlighting is lazy: a block is highlighted once it comes into view.
          await browser.evaluate(`${get('#messages .code-card[data-language="python"]')}.scrollIntoView({ block: 'center' })`);
          await browser.ready(`!!${get('#messages .code-card[data-language="python"] .code-card-source .hljs-keyword')}`, 20_000);
          assert.equal(await browser.evaluate('window.syntheticHtmlRan ?? false'), false);
          assert.equal(await browser.evaluate(`${get('#messages .message.assistant')}.querySelectorAll(':scope > div > p.note').length`), 0);
          const python = '#messages .code-card[data-language="python"]';
          const collapsed = await browser.evaluate<{ collapsed: boolean; label: string; height: number; expanded: string }>(`(() => {
            const card = ${get(python)};
            const toggle = card.querySelector('.code-card-expand');
            return { collapsed: card.querySelector('.code-card-body').classList.contains('collapsed'), label: toggle.textContent,
              height: card.querySelector('.code-card-body').getBoundingClientRect().height, expanded: toggle.getAttribute('aria-expanded') };
          })()`);
          assert.equal(collapsed.collapsed, true);
          assert.equal(collapsed.label, en ? 'Expand all (40 lines)' : '展開全部（共 40 行）');
          assert.equal(collapsed.expanded, 'false');
          await press(python + ' .code-card-expand');
          await browser.ready(`!${get(python + ' .code-card-body')}.classList.contains('collapsed') && ` +
            `${get(python + ' .code-card-body')}.getBoundingClientRect().height > ${collapsed.height + 100}`);
          assert.equal(await browser.evaluate(get(python + ' .code-card-expand') + '.getAttribute("aria-expanded")'), 'true');
          await press(python + ' .code-card-expand');

          // 2. The terminal card runs a synthetic command and shows the output and exit code; a refused one says why.
          // The reply's fences are blocks 0-6 (code), 7 (the synthetic command), 8 (the refused one) and 9 (bash).
          const nth = (index: number) => `#messages .shell-command[data-command-key="command-synthetic-cards-reply-${index}"]`;
          const [okCard, refusedCard, bashCard] = [7, 8, 9];
          assert.equal(await browser.evaluate(get(nth(okCard) + ' code') + '.textContent.trim()'), okCommand);
          assert.equal(await browser.evaluate(get(nth(refusedCard) + ' code') + '.textContent.trim()'), refusedCommand);
          const execute = nth(okCard) + ' .shell-command-execute';
          assert.equal(await browser.evaluate(get(execute) + '.textContent'), en ? 'Run' : '執行');
          assert.equal(await browser.evaluate(get(execute) + '.getAttribute("aria-label")'),
            en ? 'Run in PowerShell and show the output here' : '在 PowerShell 執行並在這裡顯示輸出');
          assert.equal(await browser.evaluate(get(nth(bashCard) + ' .shell-command-execute') + ' === null'), true);
          assert.equal(await browser.evaluate(get(nth(bashCard) + ' .shell-command-status') + '.textContent'), en
            ? 'This is a bash command. Run works with PowerShell only, so copy it to Git Bash.'
            : '這是 bash 指令。「執行」只支援 PowerShell，請複製到 Git Bash 執行。');
          // The reply's turn read external content (a knowledge tool and attached files): its runnable blocks carry a
          // visible warning, and 「執行」 still needs no confirmation (review 2026-12-11).
          const notice = await browser.evaluate<{ text: string; role: string; visible: boolean; bash: boolean }>(`(() => {
            const notice = ${get(nth(okCard) + ' .shell-command-notice')};
            return { text: notice?.textContent ?? '', role: notice?.getAttribute('role') ?? '', visible: !!notice?.checkVisibility(),
              bash: !!${get(nth(bashCard) + ' .shell-command-notice')} };
          })()`);
          assert.deepEqual(notice, { text: en ? 'This command comes from a reply that read external content. Check it before running.'
            : '這段指令出自讀取外部內容的回覆，執行前請確認內容。', role: 'note', visible: true, bash: false });
          const named = await browser.evaluate<{ language: string; file: string }>(`(() => {
            const card = ${get('#messages .code-card[data-code-key="command-synthetic-cards-reply-10"]')};
            return { language: card?.dataset.language ?? '', file: card?.querySelector('.code-card-file')?.textContent ?? '' };
          })()`);
          assert.deepEqual(named, { language: 'yaml', file: 'deploy.yml' });
          await press(execute);
          await browser.ready(`${get(nth(okCard) + ' .shell-command-result')}?.dataset.exitCode === '0'`, 90_000);
          const result = await browser.evaluate<{ output: string; status: string; label: string }>(`({
            output: ${get(nth(okCard) + ' .shell-command-output pre')}.textContent,
            status: ${get(nth(okCard) + ' .shell-command-result')}.dataset.status,
            label: ${get(nth(okCard) + ' .shell-command-result')}.textContent })`);
          assert.equal(result.output.trim(), 'synthetic-ok');
          assert.equal(result.status, 'done');
          assert.equal(result.label, en ? 'Exit code 0' : '結束代碼 0');
          assert.equal(await browser.evaluate(get(nth(okCard) + ' .shell-command-stop') + '.hidden'), true);
          await press(nth(refusedCard) + ' .shell-command-execute');
          await browser.ready(`${get(nth(refusedCard) + ' .shell-command-result')}?.dataset.status === 'refused'`, 30_000);
          assert.equal(await browser.evaluate(get(nth(refusedCard) + ' .shell-command-result') + '.textContent'), en
            ? 'OEP does not run commands as administrator or download and run code directly.'
            : await browser.evaluate<string>("import('/i18n/zh-TW.js').then(m => m.default['server.terminal-command-refused'])"));

          // 4. Image and PDF previews of the attachments under the user's message.
          const image = '#messages .message.user .chat-media-item[data-media="image"]';
          const pdf = '#messages .message.user .chat-media-item[data-media="pdf"]';
          // Previews load once they come into view, like the highlighting.
          await browser.evaluate(`${get(image)}.scrollIntoView({ block: 'center' })`);
          await browser.ready(`${get(image)}?.dataset.loaded === 'true' && ${get(image + ' img')}.naturalWidth === 240`, 20_000);
          await browser.evaluate(`${get(pdf)}.scrollIntoView({ block: 'center' })`);
          await browser.ready(`${get(pdf)}?.dataset.loaded === 'true' && ${get(pdf)}.dataset.pages === '1'`, 30_000);
          assert.equal(await browser.evaluate(get(image) + '.getAttribute("aria-label")'),
            en ? 'Open image synthetic-chart.png larger' : '放大檢視圖片 synthetic-chart.png');
          const geometry = await browser.evaluate<{ scroll: number; viewport: number }>(
            '({ scroll: document.documentElement.scrollWidth, viewport: window.innerWidth })');
          assert.ok(geometry.scroll <= geometry.viewport, JSON.stringify(geometry));

          // Screenshots: the user card with previews and tool rows, then the code and terminal cards.
          mkdirSync(shots, { recursive: true });
          const shoot = async (name: string, selector: string) => {
            await browser.evaluate(`${get(selector)}.scrollIntoView({ block: 'start' })`);
            await new Promise(resolve => setTimeout(resolve, 300));
            const { data } = await browser.command<{ data: string }>('Page.captureScreenshot', { format: 'png', fromSurface: true });
            writeFileSync(join(shots, `${name}-${locale}-${width}.png`), Buffer.from(data, 'base64'));
          };
          await shoot('user-card-tools', '#messages .message.user');
          await shoot('code-cards', '#messages .code-card[data-language="yaml"]');
          await shoot('terminal-cards', nth(okCard));

          await press(image);
          await browser.ready(`${get('dialog.chat-media-dialog')}?.open && ${get('dialog.chat-media-dialog img')}.complete`);
          await shoot('image-dialog', 'dialog.chat-media-dialog');
          await browser.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
          await browser.command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
          await browser.ready(`!${get('dialog.chat-media-dialog')}.open`);
          await press(pdf);
          await browser.ready(`!!document.querySelector('#file-preview .pdf-paper[data-rendered="1"]')`, 30_000);
        });
      }
    } finally { await browser.close(); }
  } finally { await adapter.close(); }
});
