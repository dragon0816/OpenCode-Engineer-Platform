import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { startGateway } from '../../apps/adapter/src/opencode/gateway.ts';
import { historyLimitDefaults, turnMarker } from '../../apps/adapter/src/opencode/turn-limits.ts';
import {
  conversationTurns, gatewayHelperTurns, handoffText, helperHandoff, maskBlockedSecrets, recentMessages, resumableTurn, withHelperTurns,
  type TranscriptMessage,
} from '../../apps/adapter/src/runs/helper-handoff.ts';
import type { RunRecord } from '../../packages/contracts/src/run.ts';

// Synthetic values only: a local gateway address as OEP's built-in gateway uses, and generated keys.
const gatewayUrl = 'http://127.0.0.1:4100/v1';
const gatewayKey = 'sk-synthetic-' + randomBytes(12).toString('hex');
const plantedSecret = 'sk-proj-' + 'Q7x'.repeat(10);
const scope = 'synthetic-scope';
const identity = (text: string) => text;
// Built in parts so the repository's secret scan does not take the synthetic key lines for real ones.
const keyLine = (edge: 'BEGIN' | 'END', kind = '') => ['-----' + edge, kind + 'PRIVATE KEY-----'].join(' ');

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
  // As written into the prompt (brackets, newline, and the blank line before the next part: 5 characters), it fills the bound exactly.
  assert.equal(`[Codex]\n${long.kept[0].text}\n\n`.length, 50);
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
    // A Gateway turn missing from OpenCode's transcript, though OEP did not mark it unsubmitted.
    gateway('lost', 'never-received', { state: 'failed' }), gateway(current, 'm3', { state: 'running' })];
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
    // The Gateway turn missing from the request does not drop the exchange before it: it goes before the next one present.
    'user: [Owner to Codex]', 'assistant: [Codex]',
    'user: Synthetic current question' + marker.split('\n')[0],
  ]);
  assert.equal(forwarded[2].content, '[Codex]\nSynthetic opening answer');
  assert.equal(JSON.stringify(forwarded).includes(plantedSecret), false);
  // The history window left the first Gateway turn out: helper exchanges do not count against the window, so both move
  // before the current turn, in order.
  const windowed = await ask([system, now]);
  assert.deepEqual(windowed.map(({ content }) => String(content).split('\n').slice(0, 2).join(' ').trim()), ['System',
    '[Owner to Codex] Synthetic opening question', '[Codex] Synthetic opening answer',
    '[Owner to Codex] Synthetic helper question', '[Codex] Synthetic helper answer 〔憑證已遮蔽〕', 'Synthetic current question']);
});

test('helper turns whose message never reached the helper, or that the owner took back, are not handed over', () => {
  const runs = [helper('h1', 'Synthetic delivered question', 'Synthetic delivered answer'),
    helper('h2', 'Synthetic unsent question', undefined, { state: 'failed', unsubmitted: true }),
    helper('h3', 'Synthetic restored question', undefined, { state: 'cancelled', unsubmitted: true, restored: 'r1' }),
    helper('h4', 'Synthetic taken back', undefined, { state: 'failed', restored: 'r2' }), gateway('now', 'm1', { state: 'running' })];
  assert.deepEqual(conversationTurns(runs, 'now').map(({ runId }) => runId), ['h1']);
  assert.deepEqual(gatewayHelperTurns(runs, 'now', identity).map(({ runId }) => runId), ['h1']);
  // An unsent turn of the same helper changed no native session, so the helper still continues its own.
  const later = [...runs.slice(0, 4), helper('next', '', undefined)];
  assert.equal(resumableTurn(later, 'next', 'codex_cli', scope)?.session, runs[0].external!.helperSession!.id);
});

test('a private key block is masked whole, wherever it appears', () => {
  const body = ['MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQDsynthetic', 'c3ludGhldGljLWtleS1ib2R5LWxpbmUtdHdvLW9ubHk=',
    'ZW5kIG9mIHN5bnRoZXRpYyBwcml2YXRlIGtleSBib2R5'];
  const pem = [keyLine('BEGIN'), ...body, keyLine('END')].join('\n');
  const runs = [gateway('g1', 'm1'), helper('now', '', undefined)];
  const transcript = [user('m1', 'g1', 'Synthetic key question'), assistant('m2', `Here is the key:\n${pem}\nKeep it safe.`)];
  const { prompt } = helperHandoff({ turns: conversationTurns(runs, 'now', transcript), resumed: false, redact: identity })!;
  for (const line of [...body, 'BEGIN PRIVATE KEY', 'END PRIVATE KEY']) assert.equal(prompt.includes(line), false, line);
  assert.match(prompt, /Here is the key:\n〔已遮蔽〕\nKeep it safe\./);
  // A block without its END line is masked to the end of the text.
  assert.equal(handoffText(`Start\n${keyLine('BEGIN', 'RSA ')}\n${body[0]}\n${body[1]}`, identity), 'Start\n〔已遮蔽〕');
});

test('the last masking step catches what the helper input check calls a secret', () => {
  // Called directly: removing the helper input check's pattern from this step makes these fail. The earlier
  // delegation-summary masking also catches token shapes, so through handoffText only the private key needs this step.
  const token = 'sk-proj-' + 'Q7x'.repeat(10);
  const github = 'ghp_' + 'a1'.repeat(18);
  assert.equal(maskBlockedSecrets(`Use ${token} now`), 'Use 〔已遮蔽〕 now');
  assert.equal(maskBlockedSecrets(`"${github}"`), '"〔已遮蔽〕"');
  assert.equal(maskBlockedSecrets(`Use ${'github_pat_' + 'A1b2'.repeat(12)} now`), 'Use 〔已遮蔽〕 now');
  assert.equal(maskBlockedSecrets(keyLine('BEGIN', 'EC ')), '〔已遮蔽〕');
  assert.equal(maskBlockedSecrets('An ordinary sentence about sk-learn.'), 'An ordinary sentence about sk-learn.');
});

test('each text of a delegation result is sanitized before it is written as JSON', () => {
  const token = 'sk-proj-' + 'Z9y'.repeat(10);
  const delegations = [{ delegationId: 'd1', specialist: 'Synthetic writer', status: 'succeeded',
    summary: `Wrote the report.\n${token}\nDone.`, fileIds: ['f1'], reasonDetail: `${keyLine('BEGIN')}\nc3ludGhldGlj\n${keyLine('END')}` }];
  const { prompt } = helperHandoff({ turns: [], delegations, resumed: false, redact: identity })!;
  assert.equal(prompt.includes(token), false);
  assert.equal(prompt.includes('c3ludGhldGlj'), false);
  assert.ok(prompt.includes(JSON.stringify(`Wrote the report.\n〔憑證已遮蔽〕\nDone.`)), prompt);
  assert.ok(prompt.includes('"fileIds":["f1"]'));
});

test('a shortened helper exchange keeps its speaker line', () => {
  const exchange = { runId: 'h1', before: ['current'], messages: [
    { role: 'user' as const, content: '[Owner to Codex]\n' + 'q'.repeat(500) + ' question end' },
    { role: 'assistant' as const, content: '[Codex]\n' + 'a'.repeat(500) + ' answer end' }] };
  const { messages: result } = withHelperTurns([{ role: 'user', content: 'Current' }], [exchange], () => 0, 200);
  assert.match(String(result[0].content), /^\[Owner to Codex\]\n….* question end$/s);
  assert.match(String(result[1].content), /^\[Codex\]\n….* answer end$/s);
  assert.ok(String(result[0].content).length <= 100 && String(result[1].content).length <= 100);
});

test('helper exchanges in a Gateway request are bounded, whole and counted', () => {
  const exchanges = Array.from({ length: 5 }, (_, index) => ({ runId: 'h' + index, before: ['current'],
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
  assert.deepEqual(withHelperTurns(messages, [], () => 0), { messages, added: 0, turns: 0, chars: 0 });
});

test('a quoted Gateway reply reaches a helper masked like the handoff instead of being refused (owner decision 2026-12-07)', async () => {
  const { readFileSync } = await import('node:fs');
  const turn = readFileSync(new URL('../../apps/adapter/src/runs/external-turn.ts', import.meta.url), 'utf8');
  const chat = readFileSync(new URL('../../apps/adapter/src/http/chat.ts', import.meta.url), 'utf8');
  // The old refusal of a quote whose reply may carry sources is gone; delegation keeps its own task check (delegation.ts).
  assert.doesNotMatch(turn, /external-reference-unverified/);
  // Both snapshot paths (acceptance and execution) pass the same masked quote, so their digests still agree.
  assert.equal(chat.match(/externalTurnSnapshot\([^;]*this\.helperQuote\(/g)?.length, 2);
  const quoted = handoffText(`Answer.\n${plantedSecret}\n${keyLine('BEGIN', 'RSA ')}\nMIIEsynthetic\n${keyLine('END', 'RSA ')}`, identity);
  assert.match(quoted, /^Answer\./);
  assert.doesNotMatch(quoted, new RegExp(plantedSecret));
  assert.doesNotMatch(quoted, /MIIEsynthetic/);
});
