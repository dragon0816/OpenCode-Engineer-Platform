// Main and an assistant that works only in its own conversation, in Chromium (company test PC, OEP 1.0.61, 2026-12-13:
// the owner asked 主智能體 to hand a task to 業務訪談 and Main answered by itself). Through OEP's real runtime and a
// synthetic Gateway model:
// - the 業務訪談 assistant made from its template is not a delegation target, so Main's turn that names it carries the
//   note with the link to its conversation, and Main's specialist listing shows it as `direct-only` with that link;
// - the model's reply link renders as an OEP link, and a click opens the 業務訪談 assistant's conversation (its first one
//   here), not a new browser tab;
// - a link to an assistant that no longer exists shows a plain notice.
// Synthetic agents and model only.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { listSpecialistsTool } from '../../apps/adapter/src/opencode/permissions.ts';
import { startRuntime } from '../../apps/launcher/src/runtime.ts';
import { chromium } from './chromium.ts';
import { completion, toolCall, type WireRequest } from './synthetic-completion.ts';
import { dataDirectory } from './test-data.ts';

const text = (content: unknown) => typeof content === 'string' ? content :
  Array.isArray(content) ? content.map(part => (part as { text?: string }).text ?? '').join('') : JSON.stringify(content ?? '');

test('Main points the owner to the 業務訪談 conversation with a link that opens it', { timeout: 300_000 }, async () => {
  const root = join(dataDirectory(), 'assistant-handoff');
  mkdirSync(join(root, 'run'), { recursive: true });
  const alias = 'synthetic-handoff';
  const url = 'http://example.invalid/v1';
  const prompts: string[] = [];
  const listings: unknown[] = [];
  const fakeModel: typeof fetch = async (target, init) => {
    if (String(target) === url + '/models') return Response.json({ data: [{ id: alias }] });
    const { model, messages } = JSON.parse(String(init?.body)) as WireRequest;
    const latest = messages.findLastIndex(({ role }) => role === 'user');
    const user = text(messages[latest]?.content);
    if (!user.includes('HANDOFF-')) return completion(model, [{ role: 'assistant', content: 'SYNTHETIC_REPLY' }], 'stop');
    const tools = messages.slice(latest).filter(({ role }) => role === 'tool');
    if (!tools.length) {
      prompts.push(messages.map(({ content }) => text(content)).join('\n'));
      return completion(model, toolCall(0, 'call_list', listSpecialistsTool, {}), 'tool_calls');
    }
    listings.push(text(tools[0].content));
    // The scripted model follows OEP's note: it gives the owner the link it was handed.
    const link = /\[([^\]]+)\]\((\/#assistant=[a-z0-9_-]+)\)/.exec(prompts.at(-1) ?? '');
    return completion(model, [{ role: 'assistant', content: link ? `請到 [${link[1]}](${link[2]}) 進行訪談。` : 'MAIN_ANSWERED_ITSELF' }], 'stop');
  };
  const runtime = await startRuntime(join(root, 'run'), { url, key: randomUUID(), alias, fetch: fakeModel, isolatedJob: true },
    join(root, 'profile'));
  try {
    const web = await startAdapter(root, runtime, () => {}, true);
    try {
      const page = await chromium(join(root, 'br'));
      try {
        await page.command('Page.enable');
        await page.command('Page.navigate', { url: web.pairURL() });
        await page.ready("document.querySelector('#new-session')?.disabled === false && location.hash === ''", 30_000);
        await page.evaluate("localStorage.setItem('oep.locale', 'zh-TW'); location.reload()");
        await page.ready("document.documentElement.lang === 'zh-TW' && document.querySelector('#new-session')?.disabled === false", 30_000);
        // 「+ → 新增業務訪談助手」 calls this route.
        const interview = await page.evaluate<{ id: string; name: string; workspace: string }>(`(async () => {
          const { csrf } = await (await fetch('/api/bootstrap')).json();
          const headers = { 'content-type': 'application/json', 'x-oep-csrf': csrf };
          const response = await fetch('/api/agents', { method: 'POST', headers, body: JSON.stringify({ template: 'sales-interview', locale: 'zh-TW' }) });
          if (response.status !== 201) throw new Error('assistant not created: ' + response.status);
          const { agent } = await response.json();
          return { id: agent.id, name: agent.name, workspace: agent.workspaces.find(item => item.isDefault).id };
        })()`);
        assert.equal(interview.name, '業務訪談');
        await page.evaluate('location.reload()');
        await page.ready(`document.querySelector('#new-session')?.disabled === false && document.querySelector('[data-agent="${interview.id}"]')`, 30_000);

        // A new Main conversation; the owner asks Main to have 業務訪談 do the work.
        const sessions = await page.evaluate<number>("document.querySelectorAll('#sessions [data-session]').length");
        await page.evaluate("document.querySelector('#new-session').click()");
        await page.ready(`document.querySelectorAll('#sessions [data-session]').length > ${sessions} && !document.querySelector('#prompt').disabled`, 30_000);
        await page.evaluate(`document.querySelector('#prompt').value = 'HANDOFF-1 請業務訪談幫我記錄今天的客戶拜訪'; document.querySelector('#composer').requestSubmit();`);
        await page.ready("document.querySelector('#messages .message.assistant a[data-assistant-link]')", 90_000);

        // The note reached Main's model with the link, and the listing names 業務訪談 as direct-only with the same link.
        const link = `/#assistant=${interview.id}`;
        assert.match(prompts[0], /「業務訪談」 is not a delegation target/);
        assert.ok(prompts[0].includes(`[業務訪談](${link})`), 'the note carries the link');
        const listed = (JSON.parse(String(listings[0]).replace(/^[^[{]*/, '')) as unknown);
        const entries = (Array.isArray(listed) ? listed : JSON.parse(text((listed as { content?: unknown }).content ?? '[]'))) as Record<string, unknown>[];
        const entry = entries.find(item => item.id === interview.id);
        assert.deepEqual([entry?.status, entry?.open], ['direct-only', link], JSON.stringify(entries));

        // The reply's link is an OEP link (no new tab); a click opens the 業務訪談 conversation.
        const anchor = await page.evaluate<{ href: string; target: string; label: string }>(`(() => {
          const a = document.querySelector('#messages .message.assistant a[data-assistant-link]');
          return { href: a.getAttribute('href'), target: a.target, label: a.textContent };
        })()`);
        assert.deepEqual(anchor, { href: link, target: '', label: '業務訪談' });
        await page.evaluate("document.querySelector('#messages .message.assistant a[data-assistant-link]').click()");
        const opened = await page.ready(`(async () => {
          const { csrf } = await (await fetch('/api/bootstrap')).json();
          const response = await fetch('/api/agents/${interview.id}/workspaces/${interview.workspace}/sessions', { headers: { 'x-oep-csrf': csrf } });
          const body = await response.json();
          const list = Array.isArray(body) ? body : body.sessions ?? [];
          const id = list[0]?.id;
          return id && document.querySelector('[data-session="' + id + '"][aria-current="true"]') && location.hash === '' ? id : false;
        })()`, 30_000);
        assert.ok(opened, 'the 業務訪談 conversation is shown');

        // A link to an assistant that no longer exists explains itself.
        await page.evaluate("location.hash = '#assistant=synthetic-missing'");
        await page.ready("!document.querySelector('#error').hidden && document.querySelector('#error').textContent.includes('這個智能體已無法使用')", 15_000);
      } finally { await page.close(); }
    } finally { await web.close(); }
  } finally { await runtime.stop(); }
});
