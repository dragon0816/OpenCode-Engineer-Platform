import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { canonicalWorkspaceDirectory } from '../../apps/adapter/src/runs/workspace.ts';
import { until } from '../../scripts/phase0/probe-http.ts';
import { helperAdapterRuntime, memoryHelper } from '../fixtures/external-helpers/memory-cli.ts';
import { guardedFixtureDirectory } from '../project-test-directory.ts';
import { chromium } from './chromium.ts';
import { dataDirectory } from './test-data.ts';
import { webAPI } from './web-api.ts';

const screen = "Array.from(document.querySelectorAll('.terminal-display:not([hidden]) .xterm-rows > div'), row => row.textContent.trimEnd())";

// 1.0.54 acceptance: 「在終端機執行」 under a Claude Code helper's reply seemed to do nothing. The run there clicked the
// button with a page script (element.click()), which the button ignores on purpose (see command-block.js and the
// project terminal test). A real click works; this keeps that true for a project helper's reply, not only a Gateway one.
test('a command block in a project helper reply runs in the project terminal', {
  skip: process.platform !== 'win32', timeout: 180_000,
}, async () => {
  const root = dataDirectory();
  const project = canonicalWorkspaceDirectory(guardedFixtureDirectory('oep-helper-command-'));
  writeFileSync(join(project, 'example.txt'), 'Synthetic project input');
  const marker = 'RUN-' + randomUUID().slice(0, 8);
  // Several lines, like the helper's info/validate/pack block. The marker is split so only the command's output matches.
  const reply = 'Run this in the project terminal:\n\n```powershell\nWrite-Output first\n[Console]::WriteLine(\'' +
    marker.slice(0, 4) + "' + '" + marker.slice(4) + "')\n```\n";
  const helper = memoryHelper(root, undefined, undefined, () => reply);
  // Keep the real Windows Credential Manager out of the test; the terminal reads project secrets when a shell opens.
  const secrets = new Map<string, string>();
  const projectSecretStore = { read: (target: string) => secrets.get(target), write: (target: string, value: string) => { secrets.set(target, value); },
    remove: (target: string) => { secrets.delete(target); }, list: (prefix: string) => [...secrets.keys()].filter(target => target.startsWith(prefix)) };
  const adapter = await startAdapter(root, helperAdapterRuntime(root, 'synthetic-project'), () => {}, false, undefined, undefined, {
    executor: helper.executor, intakeFixture: () => ({ installation: 'detected', login: 'signedIn', version: '1.2.3' }),
  }, undefined, undefined, { projectSecretStore });
  try {
    const api = await webAPI(adapter.pairURL());
    const json = async (response: Response, status = 200) => {
      assert.equal(response.status, status);
      return response.json();
    };
    const settingsRoute = '/api/settings/external-helpers';
    const { provider, revision } = (await json(await api.get(settingsRoute)))[0];
    await json(await api.post(settingsRoute, { provider, revision, enabled: true }));
    const { revision: choices } = await json(await api.get('/api/agents'));
    const { agent } = await json(await api.post('/api/agents', { revision: choices, name: 'Synthetic helper terminal',
      modelSource: provider, projectFolder: { path: project, confirm: true } }), 201);
    const workspace = agent.workspaces.find(({ isDefault }: { isDefault: boolean }) => isDefault).id;
    const sessions = '/api/agents/' + agent.id + '/workspaces/' + workspace + '/sessions';
    const { id } = await json(await api.post(sessions, {}), 201);
    const turn = { id: randomUUID(), text: 'Synthetic list the commands', attachments: [], workbook: false };
    await json(await api.post(sessions + '/' + id + '/turns', turn), 202);
    const run = await until(async () => {
      const found = (await json(await api.get(sessions + '/' + id + '/state'))).runs.find((item: { id: string }) => item.id === turn.id);
      return found && ['verified', 'failed', 'cancelled', 'indeterminate'].includes(found.state) ? found : undefined;
    }, 60_000);
    assert.equal(run.state, 'verified', JSON.stringify(run));

    const page = await chromium(join(root, 'c'));
    try {
      const get = (selector: string) => 'document.querySelector(' + JSON.stringify(selector) + ')';
      await page.command('Page.navigate', { url: adapter.pairURL() });
      await page.ready("document.querySelector('#stop')?.disabled === false && location.hash === ''", 30_000);
      await page.evaluate('localStorage.setItem("oep.activeSession", ' + JSON.stringify(id) + ')');
      await page.command('Page.reload');
      const button = '#messages .shell-command-run';
      await page.ready(`${get(button)}?.checkVisibility()`, 30_000);
      // A real click, as the owner gives it: a scripted click() is ignored on purpose.
      const point = await page.evaluate<{ x: number; y: number }>(`(() => {
        const element = ${get(button)};
        element.scrollIntoView({ block: 'center' });
        const rect = element.getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      })()`);
      for (const type of ['mousePressed', 'mouseReleased']) {
        await page.command('Input.dispatchMouseEvent', { type, x: point.x, y: point.y, button: 'left', clickCount: 1 });
      }
      await page.ready(`!${get('#project-terminal')}.hidden && ${screen}.includes(${JSON.stringify(marker)})`, 30_000);
    } finally { await page.close(); }
  } finally {
    await adapter.close();
    rmSync(project, { recursive: true, force: true });
  }
});
