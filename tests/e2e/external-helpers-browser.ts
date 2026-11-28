import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { chromium } from './chromium.ts';
import type { webAPI } from './web-api.ts';
import { assertWorkbenchFits, selectLocale } from './gui-locales.ts';
import type { subscriptionHelper } from '../fixtures/external-helpers/subscription.ts';
import { guardedFixtureDirectory } from '../project-test-directory.ts';

type Options = {
  page: Awaited<ReturnType<typeof chromium>>;
  api: Awaited<ReturnType<typeof webAPI>>;
  key: (key: string, code: string, windowsVirtualKeyCode: number) => Promise<void>;
  reload: (connection?: string) => Promise<void>;
  selectSetting: (section: string) => Promise<unknown>;
  signOut: () => void;
  referencePicker?: boolean;
  startSubscriptionTests: () => ReturnType<typeof subscriptionHelper>;
};

export async function verifyExternalHelpersInBrowser({ page, api, key, reload, selectSetting, signOut, referencePicker, startSubscriptionTests }: Options) {
  const enter = () => key('Enter', 'Enter', 13);
  const escape = () => key('Escape', 'Escape', 27);
  const focus = async (selector: string) => {
    const target = 'document.querySelector(' + JSON.stringify(selector) + ')';
    await page.ready(target + '?.checkVisibility() && !' + target + '.disabled');
    await page.evaluate(target + '.focus()');
  };
  const activate = async (selector: string) => { await focus(selector); await enter(); };
  const dialog = 'dialog.external-dialog[open]';
  const accept = dialog + ' button[type=submit]';
  const closePanel = 'document.querySelector("#chat-files").hidden';
  const settings = '#provider-codex_cli-detail';
  const toggle = '#provider-codex_cli-enabled';
  const chooseProvider = (provider: string) => activate('#provider-' + provider);
  const json = async (response: Response, status = 200) => {
    assert.equal(response.status, status);
    return response.json();
  };
  const session = await json(await api.post('/api/sessions', { agent: 'inspector' }), 201);
  const path = '/api/sessions/' + session.id;
  async function selectReference() {
    const { references: [reference] } = await json(await api.post(path + '/references', { picker: 'file', locale: 'zh-TW' }), 201);
    const checkbox = `#attachments [data-attachment="${reference.id}"] .reference-chip[title$="picker-reference.csv"] input`;
    await activate('#manage-attachments');
    await focus(checkbox);
    await key(' ', 'Space', 32);
    await page.ready('!!document.querySelector(' + JSON.stringify(checkbox + ':checked') + ')');
    await escape();
    await page.ready(closePanel);
  }
  await page.evaluate('localStorage.setItem("oep.activeSession", ' + JSON.stringify(session.id) + ')');
  await reload();
  await page.evaluate('document.querySelector("#open-settings").click()');
  await selectSetting('projects');
  await page.ready('!!document.querySelector("#project-classification button")');
  await activate('#project-classification button');
  await page.ready('!!document.querySelector(' + JSON.stringify(dialog) + ')');
  await activate(accept);
  await page.ready('!!document.querySelector("#project-classification [data-classification=public]")');
  assert.deepEqual(await json(await api.get('/api/settings/external-helpers/policy')), { strictMode: false, revision: 0 });
  assert.equal((await json(await api.get('/api/settings/external-helpers')))[0].confirmEachRun, false);

  for (const locale of ['zh-TW', 'en'] as const) {
    for (const width of [1440, 390]) {
      await page.command('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
      await selectLocale(page, locale);
      const labels = locale === 'zh-TW'
        ? { enable: '確認啟用', mark: '標為公開', confirm: '確認交辦', warning: '傳送至 Codex', strict: '嚴格模式：只允許標為公開的資料' }
        : { enable: 'Confirm enable', mark: 'Mark public', confirm: 'Confirm delegation', warning: 'sent to Codex',
          strict: 'Strict mode: allow only data marked public' };
      await page.evaluate('document.querySelector("#open-settings").click()');
      await selectSetting('model');
      await chooseProvider('codex_cli');
      await page.ready('document.querySelector(' + JSON.stringify(settings + ' input') + ')?.checkVisibility()');
      await page.ready('!!document.querySelector("#external-helper-strict")');
      assert.equal(await page.evaluate('document.querySelector("#external-helper-strict").closest("label").textContent'), labels.strict);
      if (locale === 'zh-TW' && width === 1440) {
        // Each helper shows its provider's logo, inline and in the vendor colours, also in the composer model menu.
        assert.deepEqual(await page.evaluate(`['codex_cli', 'claude_code', 'cursor_agent', 'gemini_cli'].map((provider) => document.querySelector(
          '#provider-' + provider + ' .provider-icon svg.provider-logo')?.dataset.mark)`), ['OpenAI', 'Claude', 'Cursor', 'Google Gemini']);
        assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('#session-alias option[value^="external:"]')]
          .map((option) => [option.value, option.querySelector('svg.provider-logo')?.dataset.logo])`),
        [['external:codex_cli', 'codex_cli'], ['external:claude_code', 'claude_code'], ['external:cursor_agent', 'cursor_agent'],
          ['external:gemini_cli', 'gemini_cli']]);
        assert.equal(await page.evaluate("getComputedStyle(document.querySelector('#provider-gemini_cli .provider-logo')).color"), 'rgb(142, 117, 178)');
        const colours = await page.evaluate<string[]>(`(() => {
          const root = document.documentElement;
          const previous = root.dataset.theme;
          const colour = (provider) => getComputedStyle(document.querySelector('#provider-' + provider + ' .provider-logo')).color;
          root.dataset.theme = 'light';
          const light = [colour('codex_cli'), colour('claude_code')];
          root.dataset.theme = 'dark';
          const dark = [colour('codex_cli'), colour('claude_code')];
          if (previous === undefined) delete root.dataset.theme; else root.dataset.theme = previous;
          return [...light, ...dark];
        })()`);
        assert.deepEqual(colours, ['rgb(0, 0, 0)', 'rgb(217, 119, 87)', 'rgb(255, 255, 255)', 'rgb(217, 119, 87)']);
      }
      const verified = locale === 'zh-TW' ? '已驗證 Windows 隔離' : 'Windows isolation verified';
      const unavailable = locale === 'zh-TW' ? '尚未驗證 Windows 隔離' : 'Windows isolation is unverified';
      const setupIssue = locale === 'zh-TW' ? '這台電腦找不到一次性的幫手設定，或設定沒有完成。' :
        'The one-time helper setup was not found on this PC, or it did not finish.';
      assert.ok(await page.evaluate(`document.querySelector('#provider-codex_cli-detail').innerText.includes(${JSON.stringify(verified)}) &&
        document.querySelector('#provider-codex_cli').innerText.includes('1.2.3')`));
      await chooseProvider('claude_code');
      assert.ok(await page.evaluate(`document.querySelector('#provider-claude_code-detail').innerText.includes(${JSON.stringify(unavailable)}) &&
        document.querySelector('#provider-claude_code .provider-warning').checkVisibility()`));
      // The reason of the last failed check is shown in the details and in the warning's label.
      assert.ok(await page.evaluate(`document.querySelector('#provider-claude_code-detail [data-isolation-issue=setup]').textContent
        .startsWith(${JSON.stringify(setupIssue)}) &&
        document.querySelector('#provider-claude_code .provider-warning').getAttribute('aria-label').includes(${JSON.stringify(setupIssue)})`));
      await chooseProvider('codex_cli');
      assert.equal(await page.evaluate(`(() => {
        const list = document.querySelector('#provider-list').getBoundingClientRect();
        const details = document.querySelector('#external-helper-pane').getBoundingClientRect();
        return ${width === 390 ? 'list.bottom <= details.top' : 'list.right <= details.left'};
      })()`), true);
      await assertWorkbenchFits(page, 'provider settings ' + locale + ' ' + width);
      const enabled = (await json(await api.get('/api/settings/external-helpers')))[0];
      if (enabled.enabled) {
        const { provider, confirmEachRun, termsConfirmed, revision } = enabled;
        await json(await api.post('/api/settings/external-helpers', { provider, enabled: false, confirmEachRun, termsConfirmed, revision }));
        await selectSetting('projects');
        await selectSetting('model');
        await page.ready('document.querySelector(' + JSON.stringify(toggle) + ')?.checked === false');
      }
      await focus(toggle);
      await key(' ', 'Space', 32);
      await page.ready('!!document.querySelector(' + JSON.stringify(dialog) + ')');
      const warning = await page.evaluate<string>('document.querySelector(' + JSON.stringify(dialog) + ').textContent');
      assert.ok(warning.includes(labels.warning) && warning.includes(labels.enable));
      await escape();
      await page.ready('!document.querySelector("dialog.external-dialog")');
      await page.ready('document.activeElement === document.querySelector(' + JSON.stringify(toggle) + ')');
      assert.equal(await page.evaluate('document.activeElement.checked'), false);
      assert.equal((await json(await api.get('/api/settings/external-helpers')))[0].enabled, false);
      await key(' ', 'Space', 32);
      await activate(accept);
      await page.ready('!!document.querySelector(' + JSON.stringify(settings + ' [data-classification]') + ')');
      const target = (await json(await api.get('/api/settings/external-helpers')))[0];
      if (!target.confirmEachRun) {
        const { provider, enabled, termsConfirmed, revision } = target;
        await json(await api.post('/api/settings/external-helpers', { provider, enabled, termsConfirmed, revision, confirmEachRun: true }));
      }
      if (target.classification !== 'public') {
        await activate(settings + ' .external-classification button');
        await activate(accept);
        await page.ready('!!document.querySelector(' + JSON.stringify(settings + ' [data-classification=public]') + ')');
      }
      const name = 'public-' + locale + '-' + width + '.txt';
      await json(await api.upload(path + '/attachments', name, 'Synthetic selected public text'), 201);
      await page.evaluate('document.querySelector("#close-settings").click()');
      await page.ready('!document.querySelector("#manage-attachments").hidden');
      await activate('#manage-attachments');
      const uploadRow = '#attachments > li:nth-last-child(1 of :has(> .external-classification))';
      const fileSelector = uploadRow + ' .external-classification';
      await page.ready('document.querySelector(' + JSON.stringify(uploadRow + ' label') + ')?.textContent === ' + JSON.stringify(name) +
        ' && !!document.querySelector(' + JSON.stringify(fileSelector + ' [data-classification=unclassified]') + ')');
      await activate(fileSelector + ' button');
      assert.equal(await page.evaluate('document.querySelector(' + JSON.stringify(accept) + ').textContent'), labels.mark);
      await activate(accept);
      await page.ready('!!document.querySelector(' + JSON.stringify(fileSelector + ' [data-classification=public]') + ')');
      await focus(uploadRow + ' label input');
      await key(' ', 'Space', 32);
      if (!await page.evaluate(closePanel)) {
        await escape();
        await page.ready(closePanel);
      }
      const includeReference = referencePicker && locale === 'zh-TW' && width === 1440;
      if (includeReference) await selectReference();
      assert.equal(await page.evaluate('!!document.querySelector("#prepare-external-helper")'), false);
      const task = 'Synthetic public coding task ' + locale + ' ' + width;
      await page.evaluate('document.querySelector("#prompt").value = ' + JSON.stringify(task));
      await activate('#send');
      const card = '.delegation-card[data-status=awaiting_confirmation]';
      await page.ready('!!document.querySelector(' + JSON.stringify(card) + ')', 25_000);
      await activate(card + ' [data-feature-focus$="-confirm"]');
      await page.ready('!!document.querySelector(' + JSON.stringify(dialog + ' pre') + ')');
      const approval = await page.evaluate<string>('document.querySelector(' + JSON.stringify(dialog) + ').textContent');
      assert.ok(approval.includes(task) && approval.includes(labels.confirm) && approval.includes(name));
      await assertWorkbenchFits(page, 'external confirmation ' + locale + ' ' + width);
      await activate(accept);
      await page.ready('!document.querySelector(' + JSON.stringify(card) + ') && ' +
        'Array.from(document.querySelectorAll(".delegation-card")).at(-1)?.dataset.status === "succeeded"');
      const state = await json(await api.get(path + '/state'));
      const latest = state.delegations.at(-1);
      assert.equal(latest.status, 'succeeded');
      assert.equal(latest.summary, 'Synthetic external reply');
      assert.deepEqual(latest.files.map(({ name }: { name: string }) => name), ['synthetic-result.txt']);
      const delegatedOutput = await api.get('/api/delegations/' + latest.delegationId + '/files/' + latest.files[0].fileId);
      assert.equal(delegatedOutput.status, 200);
      assert.equal(await delegatedOutput.text(), 'Synthetic verified output\n');
      const receipt = await json(await api.get('/api/delegations/' + latest.delegationId));
      assert.equal(receipt.externalApproval.decision, 'confirmed');
      assert.equal(receipt.externalApproval.task, task);
      assert.deepEqual(receipt.externalApproval.inputs.map(({ name }: { name: string }) => name),
        includeReference ? [name, 'picker-reference.csv'] : [name]);
    }
  }
  const setSource = async (modelSource: string) => {
    const { agent } = await json(await api.get('/api/agents/main'));
    await json(await api.post('/api/agents/main', { revision: agent.revision, action: 'edit', modelSource }));
  };
  const { provider, enabled, termsConfirmed, revision } = (await json(await api.get('/api/settings/external-helpers')))[0];
  await json(await api.post('/api/settings/external-helpers', { provider, enabled, termsConfirmed, revision, confirmEachRun: false }));
  await setSource('codex_cli');
  await reload('Connected');
  await page.ready("document.querySelector('#session-alias').value === 'external:codex_cli'");
  if (referencePicker) await selectReference();
  await page.evaluate("document.querySelector('#prompt').value = 'Synthetic direct external chat'");
  await activate('#send');
  await page.ready("document.querySelector('#messages').textContent.includes('Synthetic external reply')");
  const direct = (await json(await api.get(path + '/state'))).runs.at(-1);
  assert.equal(direct.state, 'verified');
  assert.deepEqual(direct.externalFiles.map(({ name }: { name: string }) => name), ['synthetic-result.txt']);
  const output = await api.get(path + '/external-files/' + direct.id + '/0');
  assert.equal(output.status, 200);
  assert.equal(await output.text(), 'Synthetic verified output\n');
  const folder = guardedFixtureDirectory('oep-helper-project-review-');
  const changedFile = join(folder, 'synthetic-result.txt');
  let specialist: { id: string; revision: number } | undefined;
  try {
    writeFileSync(join(folder, 'sample.txt'), 'Synthetic project input');
    const { revision } = await json(await api.get('/api/agents'));
    const { agent } = await json(await api.post('/api/agents', { revision, name: 'Synthetic external Project',
      modelSource: 'codex_cli', projectFolder: { path: folder, confirm: true } }), 201);
    specialist = agent;
    const workspace = agent.workspaces.find(({ isDefault }: { isDefault: boolean }) => isDefault).id;
    const sessions = '/api/agents/' + agent.id + '/workspaces/' + workspace + '/sessions';
    const projectSession = await json(await api.post(sessions, {}), 201);
    await page.evaluate('localStorage.setItem("oep.activeSession", ' + JSON.stringify(projectSession.id) + ')');
    await reload('Connected');
    await page.ready("document.querySelector('#composer-project-files').checkVisibility()");
    await page.evaluate(`document.querySelector('#composer-project-files').value = 'sample.txt';
      document.querySelector('#prompt').value = 'Synthetic project change';`);
    await activate('#send');
    await page.ready(`document.querySelector('${accept}')?.checkVisibility()`);
    await activate(accept);
    await page.ready("!document.querySelector('#send').disabled");
    const last = (await json(await api.get(sessions + '/' + projectSession.id + '/state'))).runs.at(-1);
    assert.notEqual(last.id, direct.id);
    assert.equal(last.state, 'verified', JSON.stringify(last));
    const changes = '/api/agents/' + agent.id + '/project-changes/' + last.id;
    assert.equal((await json(await api.get(changes))).state, 'pending');
    assert.equal(existsSync(changedFile), false);
    assert.equal((await json(await api.post(changes, { action: 'apply' }))).state, 'applied');
    assert.equal(readFileSync(changedFile, 'utf8'), 'Synthetic verified output\n');
    assert.equal((await json(await api.post(changes, { action: 'revert' }))).state, 'reverted');
    assert.equal(existsSync(changedFile), false);
  } finally {
    if (specialist) await json(await api.post('/api/agents/' + specialist.id, {
      revision: specialist.revision, action: 'edit', projectFolder: null,
    }));
    await page.evaluate('localStorage.setItem("oep.activeSession", ' + JSON.stringify(session.id) + ')');
    rmSync(folder, { recursive: true, force: true });
  }
  await setSource('gateway');
  signOut();
  await reload('Connected');
  await page.ready(`!document.querySelector('#session-alias').disabled &&
    document.querySelector('#session-alias option[value="external:codex_cli"]')?.disabled === false`);
  assert.deepEqual(await page.evaluate(`Array.from(document.querySelectorAll('#session-alias optgroup'), group => group.label)`),
    ['LLM Gateway', 'External coding agents']);
  assert.equal(await page.evaluate(`document.querySelector('#session-alias option[value="external:claude_code"]').textContent`),
    'Claude Code (enable in Settings)');
  assert.deepEqual(await page.evaluate(`(() => {
    const option = document.querySelector('#session-alias option[value="external:cursor_agent"]');
    return [option.textContent, option.disabled];
  })()`), ['Cursor Agent (enable in Settings)', true]);
  assert.deepEqual(await page.evaluate(`(() => {
    const option = document.querySelector('#session-alias option[value="external:gemini_cli"]');
    return [option.textContent, option.disabled];
  })()`), ['Gemini CLI (enable in Settings)', true]);
  await page.evaluate(`(() => {
    const menu = document.querySelector('#session-alias');
    menu.focus();
    menu.value = 'external:codex_cli';
    menu.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await page.ready(`Boolean(document.querySelector('${accept}'))`);
  const loginText = await page.evaluate<string>(`document.querySelector('${dialog}').textContent`);
  assert.match(loginText, /Codex sign-in/);
  assert.match(loginText, /Signed out/);
  assert.match(loginText, /Confidential data is blocked/);
  assert.match(loginText, /Strict mode allows only public data/);
  assert.equal(await page.evaluate(`document.activeElement === document.querySelector('${accept}')`), true);
  assert.equal(await page.evaluate(`document.querySelector('${accept}').textContent`), 'Sign in with ChatGPT');
  const advanced = dialog + ' details';
  assert.equal(await page.evaluate(`document.querySelector('${advanced} summary').textContent`), 'Advanced');
  assert.equal(await page.evaluate(`document.querySelector('${advanced} input').checkVisibility()`), false);
  await activate(advanced + ' summary');
  await page.ready(`document.querySelector('${advanced} input').checkVisibility()`);
  assert.equal(await page.evaluate(`document.querySelector('${advanced} input').type`), 'password');
  assert.match(await page.evaluate<string>(`document.querySelector('${advanced} label').textContent`), /OpenAI API key/);
  await assertWorkbenchFits(page, 'external sign-in en 390');
  await escape();
  await page.ready(`!document.querySelector('${dialog}') && document.activeElement.id === 'session-alias'`);
  assert.equal(await page.evaluate("document.querySelector('#send').disabled"), true);
  assert.match(await page.evaluate<string>("document.querySelector('#session-external-model-reason').textContent"), /Sign in to this provider/);
  const { agent } = await json(await api.get('/api/agents/main'));
  assert.equal(agent.modelSource, 'codex_cli');
  await json(await api.post('/api/agents/main', { revision: agent.revision, action: 'edit', modelSource: 'gateway' }));

  const helpers = '/api/settings/external-helpers';
  const manage = (provider: string) => '#external-helper-settings [data-external-login="' + provider + '"]';
  const contains = (text: string) => `document.querySelector('${dialog}')?.textContent.includes(${JSON.stringify(text)})`;
  await page.evaluate('document.querySelector("#open-settings").click()');
  await selectSetting('model');
  await chooseProvider('claude_code');
  await activate(manage('claude_code'));
  assert.match(await page.evaluate<string>(`document.querySelector('${dialog}').textContent`), /Setup-OEPExternalHelper\.ps1/);
  assert.equal(await page.evaluate(`document.querySelector('${accept}').disabled`), true);
  await escape();
  await page.ready(`!document.querySelector('${dialog}')`);

  const fixture = startSubscriptionTests();
  const claude = (await json(await api.get(helpers)))[1];
  await json(await api.post(helpers, { provider: claude.provider, enabled: claude.enabled, confirmEachRun: claude.confirmEachRun,
    termsConfirmed: true, revision: claude.revision }));
  for (const provider of ['codex_cli', 'claude_code', 'cursor_agent', 'gemini_cli']) await json(await api.post(helpers + '/recheck', { provider }));
  await selectSetting('projects');
  await selectSetting('model');
  await chooseProvider('codex_cli');
  await selectLocale(page, 'zh-TW');
  await page.evaluate(`Object.defineProperty(navigator.clipboard, 'writeText', {
    value: async (value) => { window.oepSyntheticClipboard = value; }, configurable: true
  })`);
  await activate(manage('codex_cli'));
  await page.ready(contains('使用 ChatGPT 帳號登入'));
  const device = dialog + ' .settings-actions > button[type=submit] + button';
  await activate(device);
  const prompt = dialog + ' .external-login-prompt';
  const link = prompt + ' a[href]';
  const closeRefreshedLogin = async (provider: string) => {
    const control = `document.querySelector(${JSON.stringify(manage(provider))})`;
    await page.ready(`document.querySelector('${dialog} [data-login-cancel]')?.hidden === true`);
    await page.evaluate(`window.oepPriorLoginControl = ${control}`);
    await escape();
    await page.ready(`!document.querySelector('dialog.external-dialog') && ${control} !== window.oepPriorLoginControl &&
      document.activeElement === ${control}`);
  };
  await page.ready(`document.querySelector('${prompt} code').textContent === 'ABCD-EFGH'`);
  assert.deepEqual(await page.evaluate(`(() => {
    const link = document.querySelector('${link}');
    return [link.textContent, link.href, link.target, link.rel];
  })()`), ['開啟登入頁面', 'https://auth.openai.com/codex/device', '_blank', 'noopener noreferrer']);
  await activate(prompt + ' div:has(> code) button');
  assert.equal(await page.evaluate('window.oepSyntheticClipboard'), 'ABCD-EFGH');
  fixture.approveDevice();
  await page.ready(contains('已使用供應商帳號登入'));
  await activate(device + ' + button');
  await page.ready(contains('尚未登入'));
  await page.evaluate(`window.oepPriorLoginControl = document.querySelector(${JSON.stringify(manage('codex_cli'))})`);
  await escape();
  await page.ready(`!document.querySelector('${dialog}') &&
    document.querySelector(${JSON.stringify(manage('codex_cli'))}) !== window.oepPriorLoginControl`);

  await selectLocale(page, 'en');
  await chooseProvider('claude_code');
  const timeout = '#provider-claude_code-detail input[type=number]:first-of-type';
  const limits = '#provider-claude_code-detail input[type=number]';
  const readLimits = () => page.evaluate<number[]>(`Array.from(document.querySelectorAll('${limits}'), field => field.valueAsNumber)`);
  const initialLimits = await readLimits();
  assert.equal(initialLimits.length, 2);
  await page.evaluate(`Array.from(document.querySelectorAll('${limits}')).forEach((field, index) => {
    field.value = ${JSON.stringify(initialLimits)}[index] + 1;
  })`);
  await activate('#provider-claude_code-limits');
  await page.ready("document.querySelector('#external-helper-settings-status').textContent === 'External helper settings saved.'");
  const savedClaude = (await json(await api.get(helpers)))[1];
  assert.deepEqual([savedClaude.timeoutSeconds, savedClaude.maxTurns], initialLimits.map((value) => value + 1));
  await page.ready(`document.activeElement.id === 'provider-claude_code-limits' && document.querySelector('${timeout}').checkVisibility()`);
  assert.deepEqual(await readLimits(), initialLimits.map((value) => value + 1));
  await activate(manage('claude_code'));
  await page.ready(contains('Sign in with a Claude subscription'));
  await activate(accept);
  await page.ready(`document.querySelector('${prompt} input').checkVisibility()`);
  await focus(prompt + ' input');
  await page.evaluate(`document.activeElement.value = ${JSON.stringify(fixture.code)}`);
  await enter();
  await page.ready(contains('Signed in (owner@example.test)'));
  await activate(device + ' + button');
  await page.ready(contains('Signed out'));
  await activate(accept);
  await page.ready(`document.querySelector('${link}')?.checkVisibility()`);
  await activate(dialog + ' [data-login-cancel]');
  await page.ready(contains('Sign-in cancelled.'));
  await closeRefreshedLogin('claude_code');

  const cursorGroup = '#external-helper-settings fieldset:has([data-external-login="cursor_agent"])';
  await chooseProvider('cursor_agent');
  for (const [locale, install, signIn, matching, keyLabel] of [
    ['en', 'Cursor CLI installation guide', 'Sign in with a Cursor subscription', 'Check that the browser shows this matching code', 'Cursor API key'],
    ['zh-TW', 'Cursor CLI 安裝指南', '使用 Cursor 訂閱登入', '請確認瀏覽器顯示相同的比對碼', 'Cursor API 金鑰'],
  ] as const) {
    await selectLocale(page, locale);
    await page.ready(`document.querySelector('${cursorGroup} a')?.textContent === ${JSON.stringify(install)}`);
    assert.equal(await page.evaluate(`document.querySelector('${cursorGroup} a').href`), 'https://cursor.com/docs/cli/installation');
    assert.equal(await page.evaluate("document.querySelector('#provider-cursor_agent-enabled').checked"), false);
    await activate(manage('cursor_agent'));
    await page.ready(contains(signIn));
    assert.equal(await page.evaluate(`document.querySelector('${advanced}').open`), false);
    await activate(advanced + ' summary');
    await page.ready(`document.querySelector('${advanced} input').checkVisibility()`);
    assert.equal(await page.evaluate(`document.querySelector('${advanced} label').textContent`), keyLabel);
    await activate(advanced + ' summary');
    assert.equal(await page.evaluate(`document.querySelector('${device}').hidden`), true);
    await activate(accept);
    await page.ready(contains(matching));
    await page.ready(`document.querySelector('${prompt} code').textContent === '123 456'`);
    assert.equal(await page.evaluate(`new URL(document.querySelector('${link}').href).origin`), 'https://cursor.com');
    assert.equal(await page.evaluate(`document.querySelector('${prompt} input').checkVisibility()`), false);
    if (locale === 'en') {
      await activate(dialog + ' [data-login-cancel]');
      await page.ready(contains('Sign-in cancelled.'));
    } else {
      fixture.approveCursor();
      await page.ready(contains('已使用供應商帳號登入'));
    }
    await closeRefreshedLogin('cursor_agent');
  }

  // Gemini CLI signs in with Google through a loopback callback on this computer, or with a Gemini API key.
  const geminiGroup = '#external-helper-settings fieldset:has([data-external-login="gemini_cli"])';
  await chooseProvider('gemini_cli');
  for (const [locale, install, setup, signIn, keyLabel, signedIn] of [
    ['en', 'Gemini CLI installation guide', '@google/gemini-cli', 'Sign in with Google', 'Gemini API key', 'Signed in (owner@example.test)'],
    ['zh-TW', 'Gemini CLI 安裝指南', '@google/gemini-cli', '使用 Google 帳號登入', 'Gemini API 金鑰', '已登入（owner@example.test）'],
  ] as const) {
    await selectLocale(page, locale);
    await page.ready(`document.querySelector('${geminiGroup} a')?.textContent === ${JSON.stringify(install)}`);
    assert.equal(await page.evaluate(`document.querySelector('${geminiGroup} a').href`), 'https://github.com/google-gemini/gemini-cli#readme');
    assert.ok(await page.evaluate(`document.querySelector('${geminiGroup}').textContent.includes(${JSON.stringify(setup)})`));
    assert.equal(await page.evaluate("document.querySelector('#provider-gemini_cli-enabled').checked"), false);
    assert.equal(await page.evaluate("document.querySelectorAll('#provider-gemini_cli-detail input[type=number]').length"), 1);
    await activate(manage('gemini_cli'));
    await page.ready(contains(signIn));
    await activate(advanced + ' summary');
    await page.ready(`document.querySelector('${advanced} input').checkVisibility()`);
    assert.equal(await page.evaluate(`document.querySelector('${advanced} label').textContent`), keyLabel);
    await activate(advanced + ' summary');
    assert.equal(await page.evaluate(`document.querySelector('${device}').hidden`), true);
    await activate(accept);
    await page.ready(`document.querySelector('${link}')?.checkVisibility()`);
    const authorize = new URL(await page.evaluate<string>(`document.querySelector('${link}').href`));
    assert.equal(authorize.origin + authorize.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
    assert.deepEqual(await page.evaluate(`[document.querySelector('${prompt} code').checkVisibility(),
      document.querySelector('${prompt} input').checkVisibility()]`), [false, false]);
    if (locale === 'en') {
      await activate(dialog + ' [data-login-cancel]');
      await page.ready(contains('Sign-in cancelled.'));
    } else {
      assert.equal((await fetch(authorize.searchParams.get('redirect_uri') + '?state=synthetic-state&code=synthetic')).status, 200);
      await page.ready(contains(signedIn));
    }
    await closeRefreshedLogin('gemini_cli');
  }
  await selectLocale(page, 'zh-TW');
  await page.command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await page.evaluate('document.querySelector("#close-settings").click()');
  console.log('External helper settings, confirmation, model source and sign-in passed in Chromium.');
}
