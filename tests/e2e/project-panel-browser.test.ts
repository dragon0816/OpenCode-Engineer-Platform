import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { until } from '../../scripts/phase0/probe-http.ts';
import { syntheticProjectGit } from '../fixtures/project-file-git.ts';
import { panelFixture, panelJSON } from '../fixtures/project-panel.ts';
import { chromium } from './chromium.ts';

test('the project panel works in Chromium at 390 px and 1440 px in English and Traditional Chinese', {
  skip: process.platform !== 'win32', timeout: 180_000,
}, async t => {
  const { adapter, api, data, project, scratch, seed } = await panelFixture(t);
  const root = join(scratch, 'working');
  mkdirSync(root);
  const git = syntheticProjectGit(root);
  git('config', 'core.autocrlf', 'false');
  const path = join(root, 'sample.txt');
  writeFileSync(path, 'before\n');
  git('add', '.');
  git('commit', '-qm', 'Add synthetic file');
  git('branch', 'synthetic-' + 'long'.repeat(25));
  const remote = join(scratch, 'origin.git');
  git('init', '--bare', remote);
  git('remote', 'add', 'origin', remote);
  writeFileSync(path, 'after\n');
  writeFileSync(join(root, '.env'), 'SYNTHETIC_MODE=example\n');
  const parent = await project('Synthetic panel project', root);
  const child = await project('Synthetic helper', root);
  for (let i = 0; i < 5; i++) seed(parent, child, `Synthetic finished task ${i}`, 'succeeded', 'codex_cli');
  const active = seed(parent, child, 'Synthetic active task', 'running', 'antigravity_cli');
  const queued = seed(parent, child, 'Synthetic queued task', 'queued');

  const page = await chromium(join(data, 'chromium'));
  try {
    const query = (selector: string) => `document.querySelector(${JSON.stringify(selector)})`;
    const click = (selector: string) => page.evaluate(query(selector) + '.click()');
    const wait = (selector: string) => page.ready(query(selector) + '?.checkVisibility()', 20_000);
    const press = async (key: string, code: number) => {
      const event = { key, code: key, windowsVirtualKeyCode: code };
      await page.command('Input.dispatchKeyEvent', { type: 'keyDown', ...event, text: key === 'Enter' ? '\r' : undefined });
      await page.command('Input.dispatchKeyEvent', { type: 'keyUp', ...event });
    };
    const viewport = (width: number) => page.command('Emulation.setDeviceMetricsOverride',
      { width, height: 900, deviceScaleFactor: 1, mobile: false });
    await viewport(1440);
    await page.command('Page.navigate', { url: adapter.pairURL() });
    const projectLink = `[data-project-agent="${parent.id}"] .project-rail-open`;
    await page.ready(`${query(projectLink)}?.checkVisibility() && !document.querySelector('#new-session')?.disabled`, 24_000);
    await click(projectLink);
    await wait('#project-panel-toggle');
    const queuedRow = `[data-lineage-run="${queued}"]`;
    let cancelled = false;

    for (const [locale, expected] of [['zh-TW', ['主機', 'Git', '子智能體', '本機', '先前的子智能體（2）']],
      ['en', ['Host', 'Git', 'Sub-agents', 'This PC', 'Previous agents (2)']]] as const) {
      for (const width of [390, 1440]) {
        await t.test(`${locale} ${width} px`, async () => {
          await page.evaluate(`import('/i18n.js').then(module => module.setLocale(${JSON.stringify(locale)}))`);
          await viewport(width);
          // The toggle sits in the conversation title row, just left of the folder button and styled like it.
          assert.deepEqual(await page.evaluate(`(() => {
            const toggle = ${query('#project-panel-toggle')};
            const folder = ${query('#toggle-project-files')};
            const a = toggle.getBoundingClientRect(), b = folder.getBoundingClientRect();
            const style = element => ['border-top-color', 'background-color', 'border-radius', 'padding-left']
              .map(name => getComputedStyle(element).getPropertyValue(name));
            return { parent: toggle.parentElement.matches('#chat-view > .page-header'), next: toggle.nextElementSibling.id,
              header: toggle.closest('header.top') === null, size: [a.width, a.height].join('x') === [b.width, b.height].join('x'),
              style: JSON.stringify(style(toggle)) === JSON.stringify(style(folder)), left: a.right <= b.left, top: a.top === b.top };
          })()`), { parent: true, next: 'toggle-project-files', header: true, size: true, style: true, left: true, top: true });
          // A long title wraps and the buttons stay on screen; without the folder button the toggle ends the row.
          assert.equal(await page.evaluate(`(() => {
            const title = ${query('#session-title')}, toggle = ${query('#project-panel-toggle')}, folder = ${query('#toggle-project-files')};
            const saved = title.textContent;
            title.textContent = 'Synthetic long first prompt '.repeat(12) + 'x'.repeat(120);
            const fits = [toggle, folder].every(button => button.getBoundingClientRect().right <= ${width}
              && button.getBoundingClientRect().left >= title.getBoundingClientRect().right);
            folder.hidden = true;
            const header = toggle.parentElement.getBoundingClientRect();
            const padding = parseFloat(getComputedStyle(toggle.parentElement).paddingRight);
            const end = Math.abs(header.right - padding - toggle.getBoundingClientRect().right) < 1;
            folder.hidden = false;
            title.textContent = saved;
            return fits && end && document.documentElement.scrollWidth <= ${width};
          })()`), true);
          await page.evaluate(query('#project-panel-toggle') + '.focus()');
          assert.equal(await page.evaluate('document.activeElement.id'), 'project-panel-toggle');
          await press('Enter', 13);
          assert.equal(await page.evaluate(query('#project-panel') + '.open'), true);
          assert.equal(await page.evaluate('document.activeElement.id'), 'project-panel-close');
          // The panel opens under its button, right edges aligned when the window has room.
          assert.equal(await page.evaluate(`(() => {
            const panel = ${query('#project-panel')}.getBoundingClientRect();
            const button = ${query('#project-panel-toggle')}.getBoundingClientRect();
            return panel.top >= button.bottom && panel.top - button.bottom <= 12 && panel.bottom <= innerHeight
              && (${width} < 600 || Math.abs(panel.right - button.right) < 1);
          })()`), true);
          await wait('#project-panel-host strong');
          await wait('#project-panel-git select');
          await wait('#project-panel-lineage details summary');
          assert.deepEqual(await page.evaluate("[...document.querySelectorAll('#project-panel h3')].map(el => el.textContent)"), expected.slice(0, 3));
          assert.match(await page.evaluate<string>(query('#project-panel-host') + '.textContent'), new RegExp(expected[3]));
          const expectedPrevious = cancelled ? expected[4].replace('2', '3') : expected[4];
          assert.equal(await page.evaluate(query('#project-panel-lineage summary') + '.textContent'), expectedPrevious);
          assert.match(await page.evaluate<string>(query(`[data-lineage-run="${active}"]`) + '.textContent'), /\d{2}:\d{2}/);
          assert.equal(await page.evaluate(query(`[data-lineage-run="${active}"] .project-lineage-provider > :last-child`) + '.textContent'), 'Antigravity');
          assert.equal(await page.evaluate(`(() => {
            const panel = ${query('#project-panel')};
            return panel.scrollWidth <= panel.clientWidth && document.documentElement.scrollWidth <= ${width}
              && panel.getBoundingClientRect().left >= 0 && panel.getBoundingClientRect().right <= ${width};
          })()`), true);

          await page.evaluate(`(() => {
            const selector = ${query('#project-panel-git select')};
            selector.value = selector.options[1].value;
            selector.dispatchEvent(new Event('change'));
            selector.closest('.project-panel-row').querySelector('button').click();
          })()`);
          await wait('.project-panel-dirty button');
          assert.equal(await page.evaluate("[...document.querySelectorAll('.project-panel-dirty button')].length"), 3);
          await click('.project-panel-dirty button:last-child');
          assert.equal(git('branch', '--show-current'), 'synthetic');
          assert.equal(await page.evaluate(query('#project-panel-git select') + '.value'), 'refs/heads/synthetic');
          await click('[data-project-form="commit"] summary');
          assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.project-panel-stage-files li')].map(el => el.textContent)"),
            ['.env', 'sample.txt']);
          assert.match(await page.evaluate<string>(query('[data-project-form="commit"] form p') + '.textContent'),
            locale === 'en' ? /secrets/ : /敏感資料/);

          if (!cancelled) {
            await panelJSON(await api.post(`/api/delegations/${queued}/cancel`, {}));
            await page.ready(`${query(queuedRow)}?.textContent.includes('已取消')`, 20_000);
            await page.ready(`${query('#project-panel-lineage summary')}?.textContent.includes('3')`);
            cancelled = true;
          }
          await press('Escape', 27);
          assert.equal(await page.evaluate(query('#project-panel') + '.open'), false);
          assert.equal(await page.evaluate('document.activeElement.id'), 'project-panel-toggle');
        });
      }
    }

    await click('#project-panel-toggle');
    await wait('#project-panel-git .project-panel-row:nth-child(2) button');
    await click('#project-panel-git .project-panel-row:nth-child(2) button');
    await wait('.project-changes button');
    await page.evaluate("[...document.querySelectorAll('.project-changes button')].find(button => button.textContent.includes('sample.txt')).click()");
    await wait('.project-diff-row[data-change="added"]');
    assert.match(await page.evaluate<string>(query('.project-diff-row[data-change="added"]') + '.textContent'), /after/);
    await click('#project-panel-toggle');
    await wait('#project-panel-lineage summary');
    await click('#project-panel-lineage summary');
    await wait('#project-panel-lineage details li button');
    await click('#project-panel-lineage details li button');
    await page.ready("[...document.querySelectorAll('#panel-tabs [role=tab]')].some(tab => tab.textContent.includes('Synthetic finished task')) || " +
      "[...document.querySelectorAll('#panel-tabs [role=tab]')].some(tab => tab.textContent.includes('Synthetic queued task'))");

    await t.test('a stalled Git push remains cancellable after a reload and a failed status poll', async () => {
      const marker = join(scratch, 'ssh-started');
      const ssh = join(scratch, 'stall-ssh.mjs');
      writeFileSync(ssh, `import { writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(marker)}, String(process.pid));
setInterval(() => {}, 60000);
`);
      const shellPath = (path: string) => '"' + path.replaceAll('\\', '/') + '"';
      git('config', 'ssh.variant', 'simple');
      git('config', 'core.sshCommand', `${shellPath(process.execPath)} ${shellPath(ssh)}`);
      git('remote', 'set-url', 'origin', 'ssh://synthetic.invalid/reload.git');
      const push = "[...document.querySelectorAll('#project-panel-git button')].find(button => button.textContent === 'Push')";
      await click('#project-panel-toggle');
      await page.ready(`${push}?.checkVisibility()`);
      await page.evaluate(`${push}.click()`);
      const pid = await until(async () => existsSync(marker) ? Number(readFileSync(marker, 'utf8')) || undefined : undefined, 15_000);
      await page.evaluate("document.documentElement.dataset.beforeReload = 'true'");
      await page.command('Page.reload');
      await page.ready(`!document.documentElement.dataset.beforeReload && ${query(projectLink)}?.checkVisibility() && !document.querySelector('#new-session')?.disabled`, 24_000);
      await click(projectLink);
      await wait('#project-panel-toggle');
      await page.evaluate(`(() => {
        const originalFetch = window.fetch;
        let polls = 0;
        window.fetch = (url, options) => {
          if (String(url).endsWith('/project-git') && JSON.parse(options?.body ?? '{}').action === 'status') {
            document.documentElement.dataset.fixtureGitPoll = String(++polls);
            if (polls === 2) return Promise.resolve(new Response('{}', { status: 503 }));
          }
          return originalFetch(url, options);
        };
      })()`);
      await click('#project-panel-toggle');
      await wait('[data-project-git-cancel]');
      await page.ready('Number(document.documentElement.dataset.fixtureGitPoll) >= 3');
      await page.ready(`${query('#project-panel-git-status')}?.textContent === 'Running Git…'`);
      await click('[data-project-git-cancel]');
      await wait('#project-panel-git select');
      assert.equal(await page.evaluate(`${query('#project-panel-git')}.hasAttribute('aria-busy')`), false);
      assert.equal(await page.evaluate(query('[data-project-git-cancel]') + ' === null'), true);
      assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
      git('remote', 'set-url', 'origin', remote);
      await page.evaluate(`${push}.click()`);
      await page.ready(`${query('#project-panel-git-status')}?.textContent.includes('completed')`);
      assert.match(git('ls-remote', remote, 'refs/heads/synthetic'), /refs\/heads\/synthetic$/);
    });
  } finally { await page.close(); }
});
