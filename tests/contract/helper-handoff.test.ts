import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { startGateway } from '../../apps/adapter/src/opencode/gateway.ts';
import { historyLimitDefaults, turnMarker } from '../../apps/adapter/src/opencode/turn-limits.ts';
import {
  conversationTurns, gatewayHelperTurns, helperHandoff, recentMessages, resumableTurn, withHelperTurns, type TranscriptMessage,
} from '../../apps/adapter/src/runs/helper-handoff.ts';
import type { RunRecord } from '../../packages/contracts/src/run.ts';

// Synthetic values only: a local gateway address as OEP's built-in gateway uses, and generated keys.
const gatewayUrl = 'http://127.0.0.1:4100/v1';
const gatewayKey = 'sk-synthetic-' + randomBytes(12).toString('hex');
const plantedSecret = 'sk-proj-' + 'Q7x'.repeat(10);
const scope = 'synthetic-scope';
const identity = (text: string) => text;

const gateway = (id: string, submissionID: string, extra: Partial<RunRecord> = {}): RunRecord => ({ id, state: 'verified', createdAt: 1,
  workspace: 'synthetic', mode: 'web-chat', alias: 'gpt-5.4-mini', submissionID, sessionID: 'upstream', retries: 0, errors: [], ...extra } as RunRecord);
const helper = (id: string, text: string, reply: string | undefined, extra: Partial<RunRecord> = {},
  provider: NonNullable<RunRecord['external']>['provider'] = 'codex_cli'): RunRecord => ({ id, state: 'verified', createdAt: 1,
  workspace: 'synthetic', mode: 'external-chat', retries: 0, errors: [],
  external: { provider, text, digest: 'd', includesSources: false, ...(reply && { reply }),
    helperSession: { id: randomUUID(), scope } }, ...extra } as RunRecord);
const user = (id: string, run: string, text: string): TranscriptMessage =>
  ({ id, type: 'user', text: text + turnMarker(run) + 'Synthetic appended context: Completed delegations [...]' });
const assistant = (id: string, text: string): TranscriptMessage => ({ id, type: 'assistant', content: [
  { type: 'reasoning', text: 'Synthetic hidden reasoning' }, { type: 'tool', text: 'Synthetic tool output' }, { type: 'text', text }] });

test('a helper is handed the conversation of both sources in order, labelled, without tool calls, reasoning or appended context', () => {
  const runs = [gateway('g1', 'm1'), helper('h1', 'Synthetic helper question', 'Synthetic helper answer'),
    gateway('g2', 'm3'), gateway('lost', 'never-received', { unsubmitted: true, state: 'failed' }), helper('now', 'Current', undefined)];
  const transcript = [user('m1', 'g1', 'Synthetic gateway question'), assistant('m2', 'Synthetic gateway answer'),
    user('m3', 'g2', 'Synthetic second question'), assistant('m4', 'Part one.'), assistant('m5', 'Part two.')];
  const turns = conversationTurns(runs, 'now', transcript);
  assert.deepEqual(turns.map(({ runId }) => runId), ['g1', 'h1', 'g2']);
  const handed = helperHandoff({ turns, resumed: false, redact: identity, delegations: [{ delegationId: 'd1', specialist: 'Synthetic writer',
    status: 'succeeded', summary: 'Synthetic delegation summary' }] })!;
  const order = ['[Owner to LLM Gateway gpt-5.4-mini]\nSynthetic gateway question', '[LLM Gateway gpt-5.4-mini]\nSynthetic gateway answer',
    '[Owner to Codex]\nSynthetic helper question', '[Codex]\nSynthetic helper answer',
    '[Owner to LLM Gateway gpt-5.4-mini]\nSynthetic second question', '[LLM Gateway gpt-5.4-mini]\nPart one.\n\nPart two.',
    'Completed delegations from this conversation', 'Synthetic delegation summary', "The owner's current message:"];
  let at = 0;
  for (const part of order) {
    const found = handed.prompt.indexOf(part, at);
    assert.ok(found >= at, part);
    at = found + part.length;
  }
  for (const hidden of ['Synthetic appended context', 'Synthetic hidden reasoning', 'Synthetic tool output', 'never-received']) {
    assert.equal(handed.prompt.includes(hidden), false, hidden);
  }
  assert.deepEqual(handed.record, { messages: 6, omitted: 0, resumed: false });
  assert.match(handed.prompt, /^\[OEP conversation handoff\]/);
  assert.ok(handed.prompt.endsWith("The owner's current message:\n\n"));
  // A turn without a reply is still handed over, and says so.
  const failed = helperHandoff({ turns: conversationTurns([helper('h2', 'Asked but failed', undefined, { state: 'failed' }), helper('x', '', undefined)], 'x'),
    resumed: false, redact: identity })!;
  assert.match(failed.prompt, /\[Codex\]\n\(no reply: the turn did not finish\)/);
  // Nothing to hand over: no text at all.
  assert.equal(helperHandoff({ turns: [], resumed: false, redact: identity }), undefined);
});

test('the handoff is sanitized: the Gateway URL and keys, planted secrets and local paths never reach a helper', { timeout: 20_000 }, async t => {
  // The relay's own redaction knows the Gateway URL and keys, as the adapter's runtime.redact does.
  const relay = await startGateway({ url: gatewayUrl, key: gatewayKey, alias: 'synthetic', web: true, trace: () => {},
    fetch: async () => new Response('{}') });
  t.after(() => relay.close());
  const runs = [gateway('g1', 'm1'), helper('h1', `Use ${gatewayUrl} with ${gatewayKey}`, `Token ghp_${'a1'.repeat(18)} and ${plantedSecret}`),
    helper('now', 'Current', undefined)];
  const transcript = [user('m1', 'g1', 'Read C:\\Users\\synthetic-owner\\notes.txt'),
    assistant('m2', `Configured "api_key": "${plantedSecret}" at ${gatewayUrl}/chat with ${relay.key}`)];
  const { prompt } = helperHandoff({ turns: conversationTurns(runs, 'now', transcript), resumed: false, redact: relay.redact })!;
  for (const leaked of [gatewayUrl, '127.0.0.1:4100', gatewayKey, relay.key, plantedSecret, 'ghp_', 'synthetic-owner']) {
    assert.equal(prompt.includes(leaked), false, leaked);
  }
  // The relay's redaction replaces a whole text that carries a Gateway secret; other texts keep their words.
  assert.match(prompt, /\[Owner to LLM Gateway gpt-5\.4-mini\]\nRead 〔路徑已遮蔽〕/);
  assert.match(prompt, /\[Codex\]\nToken 〔憑證已遮蔽〕 and 〔憑證已遮蔽〕/);
});

test('the size bound keeps the most recent messages and says how many earlier ones were left out', () => {
  const runs = Array.from({ length: 10 }, (_, index) => helper('h' + index, `Question ${index} ` + 'q'.repeat(900), `Answer ${index} ` + 'a'.repeat(900)));
  const handed = helperHandoff({ turns: conversationTurns([...runs, helper('now', '', undefined)], 'now'), resumed: false,
    redact: identity, budget: 5_000 })!;
  assert.ok(handed.record.omitted > 0 && handed.record.messages > 0);
  assert.equal(handed.record.messages + handed.record.omitted, 20);
  assert.match(handed.prompt, new RegExp(`\\(${handed.record.omitted} earlier messages are not included\\.\\)`));
  assert.match(handed.prompt, /Answer 9 /);
  assert.equal(handed.prompt.includes('Question 0 '), false);
  assert.ok(handed.prompt.length < 5_000 + 1_000);
  // The newest message alone is longer than the bound: it keeps its end, and nothing earlier is claimed as included.
  const long = recentMessages([{ speaker: 'Codex', text: 'start ' + 'x'.repeat(100) + ' end' }], 50);
  assert.equal(long.omitted, 0);
  assert.ok(long.kept[0].text.startsWith('…') && long.kept[0].text.endsWith(' end') && long.kept[0].text.length <= 50);
  // The default bound is generous: a short conversation is handed over whole.
  assert.equal(helperHandoff({ turns: conversationTurns(runs.slice(0, 3), 'none'), resumed: false, redact: identity })!.record.omitted, 0);
});

test('a helper continues its own native session past other sources, and starts fresh after its own unfinished turn', () => {
  const own = helper('h1', 'Synthetic first', 'Synthetic reply');
  const runs = [own, gateway('g1', 'm1'), helper('now', 'Third', undefined)];
  const resumed = resumableTurn(runs, 'now', 'codex_cli', scope)!;
  assert.equal(resumed.session, own.external!.helperSession!.id);
  assert.deepEqual(resumed.missed.map(({ id }) => id), ['g1']);
  // Right after its own turn: nothing missed, as before.
  assert.deepEqual(resumableTurn([own, helper('now', '', undefined)], 'now', 'codex_cli', scope)!.missed, []);
  // Another scope (settings or project changed): no resume, the whole conversation is handed over instead.
  assert.equal(resumableTurn(runs, 'now', 'codex_cli', 'other-scope'), undefined);
  // A later turn of the same helper that failed: its session may be what failed, so the next turn starts fresh.
  assert.equal(resumableTurn([own, helper('h2', 'Second', undefined, { state: 'failed' }), helper('now', '', undefined)], 'now', 'codex_cli', scope), undefined);
  // Another helper's session is never continued, and helpers without native resume never claim one.
  assert.equal(resumableTurn(runs, 'now', 'claude_code', scope), undefined);
  const cursor = helper('c1', 'Cursor first', 'Reply', {}, 'cursor_agent');
  assert.equal(resumableTurn([cursor, helper('now', '', undefined, {}, 'cursor_agent')], 'now', 'cursor_agent', scope), undefined);
});

test('a Gateway request carries helper turns as messages before the Gateway turn each preceded', { timeout: 20_000 }, async t => {
  const sent: { role: string; content: unknown }[][] = [];
  const relay = await startGateway({ url: gatewayUrl, key: gatewayKey, alias: 'synthetic', web: true, trace: () => {},
    fetch: async (_target, init) => {
      sent.push(JSON.parse(String(init?.body)).messages);
      return Response.json({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'OK' } }] });
    } });
  t.after(() => relay.close());
  const [g1, current] = [randomUUID(), randomUUID()];
  const runs = [helper('h0', 'Synthetic opening question', 'Synthetic opening answer'), gateway(g1, 'm1'),
    helper('h1', 'Synthetic helper question', `Synthetic helper answer ${plantedSecret}`),
    gateway('lost', 'never-received', { unsubmitted: true, state: 'failed' }), gateway(current, 'm3', { state: 'running' })];
  const marker = turnMarker(current);
  relay.setTurnBoundary({ id: current, marker, limits: historyLimitDefaults, signal: new AbortController().signal,
    helperTurns: () => gatewayHelperTurns(runs, current, relay.redact) });
  const ask = async (messages: { role: string; content: string }[]) => {
    const response = await fetch(relay.baseURL + '/chat/completions', { method: 'POST',
      headers: { authorization: 'Bearer ' + relay.key, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'synthetic', stream: false, messages }) });
    assert.equal(response.status, 200);
    await response.json();
    return sent.at(-1)!;
  };
  const system = { role: 'system', content: 'System' };
  const first = { role: 'user', content: 'Synthetic gateway question' + turnMarker(g1) };
  const now = { role: 'user', content: 'Synthetic current question' + marker };
  const forwarded = await ask([system, first, { role: 'assistant', content: 'Synthetic gateway answer' }, now]);
  assert.deepEqual(forwarded.map(({ role, content }) => role + ': ' + String(content).split('\n')[0]), [
    'system: System',
    'user: [Owner to Codex]', 'assistant: [Codex]',
    'user: Synthetic gateway question' + turnMarker(g1).split('\n')[0],
    'assistant: Synthetic gateway answer',
    // The Gateway turn OpenCode never received is skipped for the next one, the current turn.
    'user: [Owner to Codex]', 'assistant: [Codex]',
    'user: Synthetic current question' + marker.split('\n')[0],
  ]);
  assert.equal(forwarded[2].content, '[Codex]\nSynthetic opening answer');
  assert.equal(JSON.stringify(forwarded).includes(plantedSecret), false);
  // The history window left the first Gateway turn out: the helper turn before it is left out as well, the later one stays.
  const windowed = await ask([system, now]);
  assert.deepEqual(windowed.map(({ content }) => String(content).split('\n').slice(0, 2).join(' ').trim()), ['System',
    '[Owner to Codex] Synthetic helper question', '[Codex] Synthetic helper answer 〔憑證已遮蔽〕', 'Synthetic current question']);
});

test('helper exchanges in a Gateway request are bounded, whole and counted', () => {
  const exchanges = Array.from({ length: 5 }, (_, index) => ({ runId: 'h' + index, before: [{ id: 'current', required: true }],
    messages: [{ role: 'user' as const, content: `[Owner to Codex]\nQ${index} ` + 'q'.repeat(400) },
      { role: 'assistant' as const, content: `[Codex]\nA${index} ` + 'a'.repeat(400) }] }));
  const messages = [{ role: 'user', content: 'Current' }];
  const { messages: result, added } = withHelperTurns(messages, exchanges, id => id === 'current' ? 0 : -1, 2_000);
  assert.equal(added, 4);
  assert.equal(result.at(-1), messages[0]);
  assert.match(String(result[0].content), /^\[OEP note\] 6 earlier messages of this conversation with other assistants are not included\.\n\n\[Owner to Codex\]\nQ3 /);
  assert.match(String(result[1].content), /^\[Codex\]\nA3 /);
  assert.match(String(result[3].content), /^\[Codex\]\nA4 /);
  // No helper turns: the request is unchanged.
  assert.deepEqual(withHelperTurns(messages, [], () => 0), { messages, added: 0 });
});
