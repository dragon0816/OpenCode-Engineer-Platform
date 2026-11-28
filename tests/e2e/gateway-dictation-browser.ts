import assert from 'node:assert/strict';
import { sampleRecording, voiceAlias, voiceText } from '../fixtures/voice-gateway.ts';
import { selectLocale, type Page } from './gui-locales.ts';

type VoicePage = Page & { ready(expression: string): Promise<unknown> };

export async function verifyGatewayDictation(page: VoicePage, { desktop = false } = {}) {
  const click = (selector: string) => page.evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const change = (selector: string, value: string) => page.evaluate(`{
    const field = document.querySelector(${JSON.stringify(selector)});
    field.value = ${JSON.stringify(value)};
    field.dispatchEvent(new Event('change', { bubbles: true }));
  }`);
  const testEnabled = "!document.querySelector('#test-voice').disabled";
  await click('#open-settings');
  await click('[data-section=input]');
  if (!desktop) await change('#voice-source', 'gateway');
  else assert.equal(await page.evaluate("document.querySelector('#voice-source option[value=browser]') === null"), true);
  await page.ready(testEnabled);
  await click('#test-voice');
  await page.ready(`${testEnabled} && document.querySelector('#voice-test-status').textContent === '語音模型可以使用。'`);
  assert.deepEqual(await page.evaluate('[...document.querySelector("#voice-models").options].map(option => option.value)'), [voiceAlias]);
  assert.equal(await page.evaluate('document.querySelector("#voice-model").value'), voiceAlias);
  await click('#close-settings');
  await page.ready("!document.querySelector('#microphone').hidden && !document.querySelector('#microphone').disabled");

  if (!desktop) await page.evaluate(`
    window.syntheticVoiceTracksStopped = 0;
    navigator.mediaDevices.getUserMedia = async () => ({ getTracks: () => [{ stop() { syntheticVoiceTracksStopped++; } }] });
    window.MediaRecorder = class {
      static isTypeSupported(type) { return type === 'audio/webm;codecs=opus'; }
      state = 'inactive';
      start() { this.state = 'recording'; }
      stop() {
        this.state = 'inactive';
        queueMicrotask(() => {
          this.ondataavailable({ data: new Blob([new Uint8Array(${JSON.stringify([...sampleRecording()])})]) });
          this.onstop();
        });
      }
    };
  `);

  const locales = desktop ? ['zh-TW'] as const : ['zh-TW', 'en'] as const;
  for (const locale of locales) {
    await selectLocale(page, locale);
    assert.equal(await page.evaluate('document.querySelector("#voice-source option[value=gateway]").textContent'),
      locale === 'zh-TW' ? 'Gateway 語音模型' : 'Gateway speech model');
    const before = locale === 'zh-TW' ? '前文 ' : 'before ';
    const after = locale === 'zh-TW' ? ' 後文' : ' after';
    const result = before + (locale === 'zh-TW' ? voiceText.zh : voiceText.en) + after;
    await page.evaluate(`{
      const prompt = document.querySelector('#prompt');
      prompt.value = ${JSON.stringify(before + 'replace' + after)};
      prompt.setSelectionRange(${before.length}, ${before.length + 'replace'.length});
    }`);
    await click('#microphone');
    await page.ready(`document.querySelector('#voice-recording-status').textContent.includes(${JSON.stringify(locale === 'zh-TW' ? '錄音中' : 'Recording')})`);
    assert.equal(await page.evaluate("document.querySelector('#microphone').getAttribute('aria-pressed')"), 'true');
    if (desktop) await page.evaluate('new Promise(done => setTimeout(done, 300))'); // Let Chromium emit Opus packets from the synthetic device.
    await click('#microphone');
    await page.ready(`document.querySelector('#prompt').value === ${JSON.stringify(result)}`);
    assert.equal(await page.evaluate("document.activeElement.id === 'prompt' && document.querySelector('#voice-recording-status').hidden"), true);
  }
  await selectLocale(page, 'zh-TW');
  if (!desktop) {
    assert.equal(await page.evaluate('syntheticVoiceTracksStopped'), 2);
    await click('#open-settings');
    await change('#voice-source', 'browser');
    await click('#close-settings');
  }
  await page.evaluate("document.querySelector('#prompt').value = ''");
}
