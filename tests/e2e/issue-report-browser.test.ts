import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { startRuntime } from '../../apps/launcher/src/runtime.ts';
import { chromium } from './chromium.ts';
import { dataDirectory } from './test-data.ts';
import type { WireRequest } from './synthetic-completion.ts';

// 「回報問題」 end to end against a local GitHub stub: never the real GitHub API. Screenshots (zh-TW, 1440 px) are
// written when OEP_ISSUE_REPORT_SCREENSHOTS names a folder.
const repository = 'dragon0816/OpenCode-Engineer-Platform';
const token = ['gh', 'o_', 'BrowserSynthetic', 'Token', '0123456789'].join('');

type Call = { method: string; url: string; headers: IncomingMessage['headers']; body: string };

test('回報問題: sign in, form, editable preview and send against a GitHub stub, in zh-TW and en', { timeout: 240_000 }, async () => {
  const isolated = dataDirectory();
  const root = join(isolated, 'data');
  const audit = join(root, 'runtime');
  mkdirSync(audit, { recursive: true });
  const shots = process.env.OEP_ISSUE_REPORT_SCREENSHOTS;
  const calls: Call[] = [];
  let issueNumber = 100;
  let polls = 0;
  const github = createServer((request, response) => {
    let body = '';
    request.setEncoding('utf8');
    request.on('data', chunk => { body += chunk; });
    request.on('end', () => {
      calls.push({ method: request.method ?? '', url: request.url ?? '', headers: request.headers, body });
      const json = (status: number, value: unknown) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(value)); };
      if (request.url === '/web/login/device/code') {
        polls = 0;
        return json(200, { device_code: 'synthetic-device', user_code: 'WDJB-MJHT', verification_uri: base + '/web/login/device', interval: 1, expires_in: 900 });
      }
      if (request.url === '/web/login/oauth/access_token') {
        polls++;
        return json(200, polls < 2 ? { error: 'authorization_pending' } : { access_token: token, token_type: 'bearer', scope: 'public_repo' });
      }
      if (request.url === '/api/user') return json(200, { login: 'synthetic-reporter' });
      if (request.url === `/api/repos/${repository}/issues` && request.method === 'POST') {
        issueNumber++;
        return json(201, { number: issueNumber, html_url: `${base}/web/${repository}/issues/${issueNumber}` });
      }
      json(404, { message: 'Not Found' });
    });
  });
  await new Promise<void>(done => github.listen(0, '127.0.0.1', done));
  const address = github.address();
  assert.ok(address && typeof address === 'object');
  const base = `http://127.0.0.1:${address.port}`;
  let credential: string | undefined;
  const rewrites: string[] = [];
  const upstream: typeof fetch = async (_target, init) => {
    if (init?.method === 'GET') return Response.json({ data: [{ id: 'synthetic' }] });
    const request = JSON.parse(String(init?.body)) as WireRequest & { stream?: boolean };
    const system = String(request.messages[0]?.content ?? '');
    const user = String(request.messages.at(-1)?.content ?? '');
    assert.ok(system.includes('clear GitHub issue'), 'only the rewrite reaches the model in this test');
    rewrites.push(user);
    const input = JSON.parse(user) as { type: string };
    const content = input.type === 'bug'
      ? { title: 'Reply stays at Thinking after Send', summary: 'The reply never finishes.', steps: ['Open a chat', 'Press Send'],
        expected: 'A reply appears.', actual: 'The status stays at Thinking.' }
      : { title: 'Add a dark mode', problem: 'The bright theme is tiring at night.', proposed: 'Offer a dark theme in Appearance.' };
    return Response.json({ choices: [{ message: { role: 'assistant', content: JSON.stringify(content) }, finish_reason: 'stop' }] });
  };
  const runtime = await startRuntime(audit, { alias: 'synthetic', key: randomUUID(),
    url: 'http://gateway.example.invalid/v1', fetch: upstream, isolatedJob: true }, join(root, 'profile'));
  try {
    const adapter = await startAdapter(root, runtime, () => {}, false, undefined, undefined, undefined, undefined, undefined, {
      issueReport: { endpoints: { web: base + '/web', api: base + '/api' }, clientId: 'Iv1.synthetic00000000',
        credentials: { read: () => credential, write: value => { credential = value ?? undefined; } } },
    });
    try {
      const browser = await chromium(join(root, 'browser'));
      try {
        await browser.command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
        const shot = async (name: string) => {
          if (!shots) return;
          mkdirSync(shots, { recursive: true });
          const { data } = await browser.command<{ data: string }>('Page.captureScreenshot', { format: 'png', fromSurface: true });
          writeFileSync(join(shots, name), Buffer.from(data, 'base64'));
        };
        const run = (script: string) => browser.evaluate(`(() => { ${script} })()`);
        const click = (selector: string) => run(`document.querySelector(${JSON.stringify(selector)}).click();`);
        const text = (selector: string) => browser.evaluate<string>(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? ''`);
        await browser.command('Page.navigate', { url: adapter.pairURL() });
        await browser.ready("document.querySelector('#connection').textContent === '已連線'");

        for (const locale of ['zh-TW', 'en'] as const) {
          const copy = locale === 'zh-TW'
            ? { title: '回報問題', signIn: '登入 GitHub', signedIn: '已登入 GitHub：synthetic-reporter', model: '已用目前設定的模型整理內容',
              diagnostics: '已附上去識別化的診斷摘要', none: '新功能建議不附診斷資料', sent: '已建立 issue #',
              review: '送出前請逐字檢查' }
            : { title: 'Report an issue', signIn: 'Sign in to GitHub', signedIn: 'Signed in to GitHub as synthetic-reporter',
              model: 'The configured model rewrote', diagnostics: 'A de-identified diagnostics summary', none: 'Feature requests carry no diagnostics',
              sent: 'Created issue #', review: 'Check every word before sending' };
          await run(`localStorage.setItem('oep.locale', ${JSON.stringify(locale)}); location.reload();`);
          await browser.ready(`document.querySelector('#menu-issue-report')?.textContent === ${JSON.stringify(copy.title)}`);
          // Entry point: the header ⋯ menu.
          await run("document.querySelector('#top-menu').open = true;");
          await click('#menu-issue-report');
          await browser.ready("document.querySelector('#issue-report').open");
          await browser.ready(`!document.querySelector('#issue-report-sign-in').hidden || !document.querySelector('#issue-report-sign-out').hidden`);
          if (locale === 'zh-TW') {
            assert.equal(await text('#issue-report-sign-in'), copy.signIn);
            // 「等待你在 GitHub 授權…」 is in the page only while a device sign-in runs (1.0.63 field check: it showed with
            // GitHub not configured).
            const waiting = `document.documentElement.textContent.includes('等待你在 GitHub 授權…')`;
            assert.equal(await browser.evaluate<boolean>(waiting), false);
            // 取消 while waiting tells OEP to drop the pending device code: a poll afterwards finds nothing pending.
            await click('#issue-report-sign-in');
            await browser.ready("!document.querySelector('#issue-report-device').hidden");
            assert.equal(await text('#issue-report-device-status'), '等待你在 GitHub 授權…');
            await click('#issue-report-cancel-sign-in');
            await browser.ready("document.querySelector('#issue-report-device').hidden && !document.querySelector('#issue-report-sign-in').hidden");
            assert.equal(await browser.evaluate<boolean>(waiting), false);
            assert.equal(await browser.evaluate<string>(`(async () => {
              const { request } = await import('/api.js');
              for (let tries = 0; tries < 50; tries++) {
                const result = await request('/api/issue-report/sign-in/poll', { data: {} });
                if (result.state === 'idle') return 'idle';
                await new Promise(done => setTimeout(done, 100));
              }
              return 'still pending';
            })()`), 'idle');
            assert.equal(credential, undefined);
            await click('#issue-report-sign-in');
            await browser.ready("!document.querySelector('#issue-report-device').hidden");
            assert.equal(await text('#issue-report-user-code'), 'WDJB-MJHT');
            assert.equal(await browser.evaluate<string>("document.querySelector('#issue-report-device-link').href"), base + '/web/login/device');
            await shot('issue-report-sign-in-zh-TW-1440.png');
            await browser.ready(`document.querySelector('#issue-report-account-status').textContent === ${JSON.stringify(copy.signedIn)}`, 20_000);
            assert.ok(await browser.evaluate<boolean>("document.querySelector('#issue-report-device').hidden"));
            assert.deepEqual(JSON.parse(credential!), { token, login: 'synthetic-reporter' });
          } else {
            assert.equal(await text('#issue-report-account-status'), copy.signedIn);
          }

          // A bug: model rewrite, de-identified diagnostics, editable preview.
          await run(`document.querySelector('#issue-report-form input[value="bug"]').click();
            const area = document.querySelector('#issue-report-description');
            area.value = 'After Send the reply stays at Thinking. Log at C:\\\\Users\\\\synthuser\\\\run.log';
            area.dispatchEvent(new Event('input', { bubbles: true }));`);
          assert.ok(!(await browser.evaluate<boolean>("document.querySelector('#issue-report-diagnostics-note').hidden")));
          if (locale === 'zh-TW') await shot('issue-report-form-zh-TW-1440.png');
          await click('#issue-report-make-preview');
          await browser.ready("!document.querySelector('#issue-report-preview').hidden", 60_000);
          assert.equal(await browser.evaluate<string>("document.querySelector('#issue-report-issue-title').value"), 'Bug: Reply stays at Thinking after Send');
          const body = await browser.evaluate<string>("document.querySelector('#issue-report-issue-body').value");
          for (const part of ['## Steps to reproduce', '## Environment', `- App language: ${locale}`, '## Diagnostics (de-identified)', '[path]']) {
            assert.ok(body.includes(part), part);
          }
          assert.ok(!body.includes('synthuser'));
          assert.ok((await text('#issue-report-rewrite')).includes(copy.model));
          assert.ok((await text('#issue-report-diagnostics')).includes(copy.diagnostics));
          // The review note is honest (masking is best effort) and uses the warning tone, not grey help text.
          assert.ok((await text('#issue-report-masked-note')).includes(copy.review), await text('#issue-report-masked-note'));
          const note = await browser.evaluate<{ background: string; weight: string; visible: boolean }>(`(() => {
            const node = document.querySelector('#issue-report-masked-note');
            const style = getComputedStyle(node);
            return { background: style.backgroundColor, weight: style.fontWeight, visible: node.getBoundingClientRect().height > 0 };
          })()`);
          assert.ok(note.visible);
          assert.notEqual(note.background, 'rgba(0, 0, 0, 0)');
          assert.equal(note.weight, '600');
          if (locale === 'zh-TW') await shot('issue-report-preview-zh-TW-1440.png');
          const before = calls.filter(call => call.url.endsWith('/issues')).length;
          assert.equal(before, locale === 'zh-TW' ? 0 : 2, 'nothing is sent before 送出');
          await run(`const title = document.querySelector('#issue-report-issue-title');
            title.value = 'Edited by the reporter: reply stuck';
            const body = document.querySelector('#issue-report-issue-body');
            body.value = body.value + '\\nReporter note: edited in preview.';`);
          await click('#issue-report-send');
          await browser.ready("!document.querySelector('#issue-report-done').hidden", 20_000);
          const bugIssue = calls.filter(call => call.url.endsWith('/issues')).at(-1)!;
          const sentBug = JSON.parse(bugIssue.body);
          assert.equal(sentBug.title, 'Edited by the reporter: reply stuck');
          assert.ok(sentBug.body.endsWith('\nReporter note: edited in preview.'));
          assert.deepEqual(sentBug.labels, ['bug']);
          assert.equal(bugIssue.headers.authorization, 'Bearer ' + token);
          assert.ok((await text('#issue-report-sent')).startsWith(copy.sent + issueNumber));
          const url = await browser.evaluate<string>("document.querySelector('#issue-report-url').href");
          assert.equal(url, `${base}/web/${repository}/issues/${issueNumber}`);
          assert.equal(await browser.evaluate<string>("document.querySelector('#issue-report-url').target"), '_blank');

          // A feature request: no diagnostics.
          await click('#issue-report-again');
          await run(`document.querySelector('#issue-report-form input[value="feature"]').click();
            document.querySelector('#issue-report-form').dispatchEvent(new Event('change'));
            document.querySelector('#issue-report-description').value = 'Please add a dark mode.';`);
          assert.ok(await browser.evaluate<boolean>("document.querySelector('#issue-report-diagnostics-note').hidden"));
          await click('#issue-report-make-preview');
          await browser.ready("!document.querySelector('#issue-report-preview').hidden", 60_000);
          const featureBody = await browser.evaluate<string>("document.querySelector('#issue-report-issue-body').value");
          assert.ok(featureBody.includes('## Proposed behaviour'));
          assert.ok(!featureBody.includes('Diagnostics'));
          assert.ok((await text('#issue-report-diagnostics')).includes(copy.none));
          await click('#issue-report-send');
          await browser.ready("!document.querySelector('#issue-report-done').hidden", 20_000);
          const sentFeature = JSON.parse(calls.filter(call => call.url.endsWith('/issues')).at(-1)!.body);
          assert.deepEqual(sentFeature.labels, ['enhancement']);
          assert.ok(!sentFeature.body.includes('Diagnostics'));
          // My reports lists the reports filed from this computer. Only an https://github.com/ address becomes a link: the
          // stub's local address is shown as text.
          await browser.ready(`document.querySelectorAll('#issue-report-list li').length === ${locale === 'zh-TW' ? 2 : 4}`);
          assert.equal(await browser.evaluate<number>("document.querySelectorAll('#issue-report-list a').length"), 0);
          await run("document.querySelector('#issue-report').close();");
        }

        // The Doctor and Settings → About entry points open the same dialog.
        await run("document.querySelector('#doctor-panel').showModal();");
        await click('#doctor-issue-report');
        await browser.ready("document.querySelector('#issue-report').open && !document.querySelector('#doctor-panel').open");
        await run("document.querySelector('#issue-report').close();");
        assert.ok(await browser.evaluate<boolean>("Boolean(document.querySelector('#about-issue-report.issue-report-opener'))"));
        // Sign out clears the stored sign-in.
        await click('#about-issue-report');
        await browser.ready("!document.querySelector('#issue-report-sign-out').hidden");
        await click('#issue-report-sign-out');
        await browser.ready("!document.querySelector('#issue-report-sign-in').hidden");
        assert.equal(credential, undefined);
        // The model saw only de-identified text, and the page never received the token.
        assert.ok(rewrites.every(input => !input.includes('synthuser')));
        const page = await browser.evaluate<string>('document.documentElement.outerHTML');
        assert.ok(!page.includes(token));
      } finally { await browser.close(); }
    } finally { await adapter.close(); }
  } finally {
    await runtime.stop();
    await new Promise<void>(done => github.close(() => done()));
  }
});
