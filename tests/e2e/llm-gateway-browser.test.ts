import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { BuiltinGateway } from '../../apps/adapter/src/llm-gateway/control.ts';
import type { GatewayCli } from '../../apps/adapter/src/llm-gateway/control.ts';
import { startRuntime } from '../../apps/launcher/src/runtime.ts';
import { chromium } from './chromium.ts';
import { assertUiText } from './forbidden-shell-text.ts';
import { selectLocale } from './gui-locales.ts';
import { dataDirectory } from './test-data.ts';

// Settings > Models > Built-in LLM gateway in both languages, with a fake gateway, firewall and clipboard: no real
// gateway, scheduled task, firewall rule or clipboard is touched.
test('the built-in LLM gateway card shows status, copies the key without showing it and keeps loopback on a declined prompt',
  { timeout: 180_000 }, async () => {
    const isolated = dataDirectory();
    const root = join(isolated, 'data');
    const home = join(isolated, 'gateway');
    mkdirSync(join(root, 'runtime'), { recursive: true });
    mkdirSync(home);
    writeFileSync(join(home, 'gateway.json'), '{}');
    const key = ['sk', 'oep', randomBytes(16).toString('hex')].join('-');
    writeFileSync(join(home, 'gateway.env'), ['LITELLM_MASTER_KEY', key].join('=') + '\n');
    const facts = { state: 'serving', ours: true, allow_lan: false };
    const calls: string[][] = [];
    const cli: GatewayCli = async (args) => {
      calls.push(args);
      if (args[0] === 'status') {
        return { code: 0, json: { ok: true, ...facts, port: 4000, managed: true, configured: true,
          token: { present: true, days_left: 21.4, expired: false }, autostart: { on: true } } };
      }
      if (args[0] === 'stop') facts.state = 'stopped';
      if (args[0] === 'stop') facts.ours = false;
      return { code: 0, json: { ok: true } };
    };
    const copied: string[] = [];
    const builtinGateway = new BuiltinGateway({ home, cli, platform: 'win32', helper: 'helper.ps1',
      firewall: async (argv) => ({ code: argv.at(-1)!.includes('Start-Process') ? 1223 : 0,
        stdout: argv.at(-1)!.includes('Get-NetFirewallRule -Name') && !argv.at(-1)!.includes('Start-Process') ? 'absent' : '' }),
      clipboard: async (value) => { copied.push(value); return true; } });
    const runtime = await startRuntime(join(root, 'runtime'), { alias: 'synthetic', key: randomUUID(),
      url: 'http://gateway.example.invalid/v1', fetch: async () => Response.json({ data: [{ id: 'synthetic' }] }), isolatedJob: true },
    join(root, 'profile'));
    try {
      const adapter = await startAdapter(root, runtime, () => {}, false, undefined, undefined, undefined, undefined, undefined,
        { builtinGateway });
      try {
        const page = await chromium(join(root, 'browser'));
        try {
          const click = (selector: string) => page.evaluate('document.querySelector(' + JSON.stringify(selector) + ').click()');
          const text = (selector: string) => page.evaluate<string>('document.querySelector(' + JSON.stringify(selector) + ').textContent');
          const shown = (selector: string) => 'Boolean(document.querySelector(' + JSON.stringify(selector) + ')?.checkVisibility())';
          await page.command('Page.navigate', { url: adapter.pairURL() });
          await page.ready("document.querySelector('#connection').textContent === '已連線'");
          await click('#open-settings');
          await click('#settings-nav [data-section=model]');
          await page.ready(shown('#llm-gateway-card') + " && document.querySelector('#llm-gateway-state').textContent !== ''");
          assert.equal(await text('#llm-gateway-title'), '內建 LLM Gateway');
          assert.equal(await text('#llm-gateway-state'), '運作中（連接埠 4000）');
          assert.equal(await text('#llm-gateway-token'), '公司登入憑證還有 21 天到期。');
          assert.equal(await text('#llm-gateway-lan'), '只有這台電腦可以使用。');
          assert.equal(await text('#llm-gateway-firewall'), 'Windows 防火牆：沒有對區域網路開放。');
          for (const id of ['stop', 'test', 'refresh', 'copy-key']) assert.ok(await page.evaluate(shown('#llm-gateway-' + id)), id);
          assert.equal(await page.evaluate(shown('#llm-gateway-start')), false);
          assert.equal(await page.evaluate(shown('#llm-gateway-upstream')), false);

          await click('#llm-gateway-copy-key');
          await page.ready("document.querySelector('#llm-gateway-message').textContent.startsWith('金鑰已複製')");
          assert.deepEqual(copied, [key]);
          assert.equal(await page.evaluate<boolean>('document.documentElement.outerHTML.includes(' + JSON.stringify(key) + ')'), false);

          await click('#llm-gateway-lan-toggle');
          await page.ready("document.querySelector('#llm-gateway-message').textContent.startsWith('你沒有同意系統管理員權限')");
          assert.equal(await page.evaluate<boolean>('document.querySelector("#llm-gateway-lan-toggle").checked'), false);
          assert.ok(!calls.some(args => args[0] === 'set'), 'a declined prompt keeps the gateway on loopback');

          const card = await page.evaluate<string>('document.querySelector("#llm-gateway-card").innerText');
          assertUiText(card, 'llm gateway zh-TW');
          assert.doesNotMatch(card, /LiteLLM|Kerberos|SPNEGO|YAML|venv|pid\b|token file|handoff/i);

          await selectLocale(page, 'en');
          await click('#open-settings');
          await click('#settings-nav [data-section=model]');
          await page.ready("document.querySelector('#llm-gateway-title').textContent === 'Built-in LLM gateway'");
          await page.ready("document.querySelector('#llm-gateway-state').textContent === 'Running (port 4000)'");
          assert.equal(await text('#llm-gateway-token'), 'The company sign-in expires in 21 days.');
          assert.equal(await text('#llm-gateway-copy-key'), 'Copy key for another computer');
          await click('#llm-gateway-stop');
          await page.ready("document.querySelector('#llm-gateway-state').textContent === 'Stopped (port 4000)'");
          assert.ok(await page.evaluate(shown('#llm-gateway-start')));
          assert.equal(await page.evaluate(shown('#llm-gateway-stop')), false);
          const english = await page.evaluate<string>('document.querySelector("#llm-gateway-card").innerText');
          assertUiText(english, 'llm gateway en');
          assert.doesNotMatch(english, /LiteLLM|Kerberos|SPNEGO|YAML|venv|pid\b|token file|handoff/i);
          await selectLocale(page, 'zh-TW');
        } finally { await page.close(); }
      } finally { await adapter.close(); }
    } finally { await runtime.stop(); }
  });
